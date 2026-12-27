#!/usr/bin/env bash
# Publish signed APT and RPM repositories for stable Orca Linux releases to the
# public R2 bucket behind https://downloads.orca.dev.
# Run by .github/workflows/release-mirror-r2.yml after each stable release.
#
# Usage:
#   publish-linux-repos-r2.sh --tag v1.4.324 [--dry-run] [--work-dir DIR]
#                             [--local-dir DIR] [--allow-backfill]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../../.." && pwd)"
REPO="${REPO:-stablyai/orca}"
BUCKET="${BUCKET:-orca-downloads}"
PUBLIC_BASE="${PUBLIC_BASE:-https://downloads.orca.dev}"
CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-57e6ddd3bb755dbf8e8dc7ff557e9014}"
R2_ENDPOINT="${R2_ENDPOINT:-https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com}"
KEYRING_ASC_PATH="${KEYRING_ASC_PATH:-$REPO_ROOT/resources/linux/packaging/orca-archive-keyring.asc}"

APT_KEEP=5; RPM_KEEP=5; POOL_KEEP=10; PRUNE_DAYS=7; EXPIRY_WARN_DAYS=90
TAG=""; DRY_RUN=0; WORK_DIR=""; LOCAL_DIR=""; ALLOW_BACKFILL=0

log() { printf '[linux-repos] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
warn() {
  log "WARNING: $*"
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    printf '::warning::%s\n' "$*"
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tag) TAG="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --work-dir) WORK_DIR="${2:-}"; shift 2 ;;
    --local-dir) LOCAL_DIR="${2:-}"; shift 2 ;;
    --allow-backfill) ALLOW_BACKFILL=1; shift ;;
    -h|--help) log "Usage: $0 --tag vX.Y.Z [--dry-run] [--work-dir DIR] [--local-dir DIR] [--allow-backfill]"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

# Strict stable desktop semver only: refuse -rc., prereleases, android-v*, hourly, adhoc.
[[ "$TAG" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || \
  die "refusing non-stable tag '$TAG' (expected strict stable semver vX.Y.Z)"
VERSION="${TAG#v}"

HAS_R2_CREDS=0
if [[ -n "${R2_ACCESS_KEY_ID:-}" && -n "${R2_SECRET_ACCESS_KEY:-}" ]]; then
  HAS_R2_CREDS=1
  export AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
elif [[ "$DRY_RUN" != "1" ]]; then
  die "R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY must be set (or pass --dry-run)"
fi
export AWS_DEFAULT_REGION=auto AWS_EC2_METADATA_DISABLED=true
export AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
[[ -n "${LINUX_REPO_GPG_PRIVATE_KEY:-}" ]] || die "LINUX_REPO_GPG_PRIVATE_KEY must be set"

WORK_DIR="${WORK_DIR:-${TMPDIR:-/tmp}/orca-linux-repos/$TAG}"
mkdir -p "$WORK_DIR"
GNUPGHOME="$(mktemp -d "${TMPDIR:-/tmp}/orca-linux-gpg-XXXXXX")"; chmod 700 "$GNUPGHOME"
RPMDB_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orca-linux-rpmdb-XXXXXX")"
cleanup() {
  [[ -d "${GNUPGHOME:-}" ]] && { gpgconf --homedir "$GNUPGHOME" --kill gpg-agent >/dev/null 2>&1 || true; rm -rf "$GNUPGHOME"; }
  [[ -d "${RPMDB_DIR:-}" ]] && rm -rf "$RPMDB_DIR"
}
trap cleanup EXIT

retry() {
  local attempts="$1" n=1 delay=3; shift
  until "$@"; do
    (( n >= attempts )) && { log "giving up after $n attempts: $*"; return 1; }
    log "attempt $n failed, retrying in ${delay}s: $*"
    sleep "$delay"; n=$((n + 1)); delay=$(( delay < 60 ? delay * 2 : 60 ))
  done
}

DEB_AMD64="orca-ide_${VERSION}_amd64.deb"
DEB_ARM64="orca-ide_${VERSION}_arm64.deb"
RPM_X64="orca-ide-${VERSION}.x86_64.rpm"
RPM_ARM64="orca-ide-${VERSION}.aarch64.rpm"
MANIFEST_X64="latest-linux.yml"
MANIFEST_ARM64="latest-linux-arm64.yml"

STAGE_DIR="$WORK_DIR/stage"; rm -rf "$STAGE_DIR"
KEYS_DIR="$STAGE_DIR/keys"
APT_DIR="$STAGE_DIR/apt"
APT_POOL="$APT_DIR/pool/main/o/orca-ide"
APT_DIST="$APT_DIR/dists/stable"
RPM_DIR="$STAGE_DIR/rpm/stable"
RPM_PKG="$RPM_DIR/packages"
mkdir -p "$KEYS_DIR" "$APT_POOL" "$APT_DIST/main/binary-amd64" "$APT_DIST/main/binary-arm64" "$RPM_PKG"

# 1. Fetch or locate release assets and verify exact size + SHA-512 against manifests.
if [[ -n "$LOCAL_DIR" ]]; then
  DL_DIR="$LOCAL_DIR"
  for asset in "$MANIFEST_X64" "$MANIFEST_ARM64" "$DEB_AMD64" "$DEB_ARM64" "$RPM_X64" "$RPM_ARM64"; do
    [[ -f "$DL_DIR/$asset" ]] || die "missing local asset: $DL_DIR/$asset"
  done
else
  DL_DIR="$WORK_DIR/downloads"; mkdir -p "$DL_DIR"
  RELEASE_JSON="$(retry 10 gh api "repos/$REPO/releases/tags/$TAG")"
  jq -e '.draft == false and .prerelease == false' <<<"$RELEASE_JSON" >/dev/null || \
    die "refusing draft or prerelease GitHub Release for $TAG"
  sha256_of() { command -v sha256sum >/dev/null && sha256sum "$1" | cut -d' ' -f1 || shasum -a 256 "$1" | cut -d' ' -f1; }
  verify_gh() {
    [[ -f "$1" && "$(wc -c <"$1" | tr -d ' ')" == "$2" ]] || return 1
    [[ "$3" != sha256:* || "$(sha256_of "$1")" == "${3#sha256:}" ]]
  }
  dl_once() {
    curl -fL --retry 8 --retry-all-errors --retry-delay 5 --connect-timeout 20 \
      -H "Accept: application/octet-stream" -C - -o "$2" "$1" || true
    verify_gh "$2" "$3" "$4" && return 0
    rm -f "$2"; return 1
  }
  for name in "$MANIFEST_X64" "$MANIFEST_ARM64" "$DEB_AMD64" "$DEB_ARM64" "$RPM_X64" "$RPM_ARM64"; do
    asset="$(jq -c --arg n "$name" '.assets[] | select(.name == $n)' <<<"$RELEASE_JSON")"
    [[ -n "$asset" ]] || die "asset not found in release $TAG: $name"
    size="$(jq -r .size <<<"$asset")"; digest="$(jq -r '.digest // ""' <<<"$asset")"
    out="$DL_DIR/$name"
    verify_gh "$out" "$size" "$digest" 2>/dev/null && continue
    log "downloading $name ($size bytes)"
    retry 10 dl_once "https://github.com/$REPO/releases/download/$TAG/$name" "$out" "$size" "$digest" || \
      die "failed to download/verify GitHub asset $name"
  done
fi

python3 - "$VERSION" "$DL_DIR" "$MANIFEST_X64" "$DEB_AMD64" "$RPM_X64" "$MANIFEST_ARM64" "$DEB_ARM64" "$RPM_ARM64" <<'PY'
import base64, hashlib, os, sys
ver, d = sys.argv[1], sys.argv[2]
for m, names in ((sys.argv[3], sys.argv[4:6]), (sys.argv[6], sys.argv[7:9])):
    mver, files, in_f, cur = None, {}, False, None
    for raw in open(os.path.join(d, m), encoding='utf-8'):
        line = raw.rstrip('\r\n')
        if not line.strip() or line.lstrip().startswith('#'): continue
        if not line[0].isspace():
            in_f, cur = line.startswith('files:'), None
            if line.startswith('version:'): mver = line.split(':', 1)[1].strip().strip("'\"")
            continue
        if not in_f: continue
        s = line.strip()
        if s.startswith('- '): cur, s = {}, s[2:].strip()
        if cur is not None and ':' in s:
            k, v = s.split(':', 1); cur[k.strip()] = v.strip().strip("'\"")
            if 'url' in cur: files[os.path.basename(cur['url'])] = cur
    if mver != ver: sys.exit(f"{m}: version '{mver}' != '{ver}'")
    for name in names:
        e = files.get(name) or sys.exit(f"{m}: missing entry for {name}")
        p = os.path.join(d, name)
        if os.path.getsize(p) != int(e['size']): sys.exit(f"{name}: size mismatch against {m}")
        h = hashlib.sha512()
        with open(p, 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''): h.update(chunk)
        if base64.b64encode(h.digest()).decode() != e['sha512']: sys.exit(f"{name}: sha512 mismatch against {m}")
PY

# 2. Debian 12 dpkg compatibility guard: refuse any .zst member in .deb archives.
for deb in "$DEB_AMD64" "$DEB_ARM64"; do
  members="$(ar t "$DL_DIR/$deb")" || die "failed to inspect ar members of $deb"
  zst="$(printf '%s\n' "$members" | grep -E '\.zst$' || true)"
  [[ -z "$zst" ]] || die "$deb contains zstd member(s) ($zst), incompatible with Debian 12 dpkg"
done

# 3. Import GPG key into isolated GNUPGHOME, check expiry, verify committed keyring.
(umask 077; printf '%s' "$LINUX_REPO_GPG_PRIVATE_KEY" > "$GNUPGHOME/import.key")
if ! printf '%s' "${LINUX_REPO_GPG_PASSPHRASE:-}" | \
  gpg --batch --yes --homedir "$GNUPGHOME" --pinentry-mode loopback --passphrase-fd 0 \
  --import "$GNUPGHOME/import.key" >/dev/null 2>"$GNUPGHOME/import.err"; then
  rm -f "$GNUPGHOME/import.key"
  die "GPG key import failed: $(cat "$GNUPGHOME/import.err")"
fi
rm -f "$GNUPGHOME/import.key" "$GNUPGHOME/import.err"

gpg --batch --homedir "$GNUPGHOME" --with-colons --list-secret-keys > "$GNUPGHOME/sec.colons"
KEY_INFO="$(python3 - "$GNUPGHOME/sec.colons" "$EXPIRY_WARN_DAYS" <<'PY'
import sys, time
now, warn_d = int(time.time()), int(sys.argv[2])
primaries, signers, cur = [], [], None
for line in open(sys.argv[1], encoding='utf-8', errors='replace'):
    p = line.rstrip('\n').split(':')
    if p[0] in ('sec', 'ssb'):
        cur = (p[0], p[1], int(p[6]) if len(p) > 6 and p[6].isdigit() else None, p[11] if len(p) > 11 else '', len(p) > 14 and p[14] == '#')
    elif p[0] == 'fpr' and cur is not None:
        rec, val, exp, caps, stub = cur; fpr = p[9]; cur = None
        if rec == 'sec': primaries.append(fpr)
        if not stub and 's' in caps: signers.append((fpr, val, exp))
primaries = sorted(set(primaries))
if len(primaries) != 1: sys.exit(f"expected 1 secret primary key, found {len(primaries)}")
active = [(f, e) for f, v, e in signers if v not in ('e', 'r') and (e is None or e > now)]
if not active: sys.exit("no active non-expired signing key or subkey found")
print(primaries[0])
print(",".join(f for f, _ in active))
for f, e in active:
    if e is not None and (e - now) // 86400 < warn_d:
        print(f"WARN:signing key {f} expires in {(e - now) // 86400} days (< {warn_d}d)")
PY
)"
KEY_FPR="$(printf '%s\n' "$KEY_INFO" | sed -n '1p')"
SIGNING_FPRS="$(printf '%s\n' "$KEY_INFO" | sed -n '2p')"
while IFS= read -r w; do [[ "$w" == WARN:* ]] && warn "${w#WARN:}"; done <<<"$KEY_INFO"
log "imported signing key $KEY_FPR"

gpg --batch --yes --homedir "$GNUPGHOME" --armor --export "$KEY_FPR" > "$KEYS_DIR/exported.asc"
[[ -s "$KEYS_DIR/exported.asc" ]] || die "exported public key is empty"
if [[ -s "$KEYRING_ASC_PATH" ]]; then
  gpg --batch --homedir "$GNUPGHOME" --show-keys --with-colons "$KEYRING_ASC_PATH" > "$GNUPGHOME/kr.colons"
  awk -F: -v pf="$KEY_FPR" -v sf="$SIGNING_FPRS" '
    $1=="pub" || $1=="sub" { rec=$1; next }
    $1=="fpr" && rec!="" { all[$10]=1; if (rec=="pub") pub[$10]=1; rec="" }
    END {
      if (!(pf in pub)) { print "signing primary key does not match committed keyring" > "/dev/stderr"; exit 1 }
      n = split(sf, arr, ",")
      for (i=1; i<=n; i++) if (arr[i]!="" && !(arr[i] in all)) { print "signing subkey missing from committed keyring" > "/dev/stderr"; exit 1 }
    }
  ' "$GNUPGHOME/kr.colons"
  cp "$KEYRING_ASC_PATH" "$KEYS_DIR/orca-archive-keyring.asc"
else
  cp "$KEYS_DIR/exported.asc" "$KEYS_DIR/orca-archive-keyring.asc"
fi
rm -f "$KEYS_DIR/exported.asc"
gpg --batch --yes --homedir "$GNUPGHOME" --dearmor < "$KEYS_DIR/orca-archive-keyring.asc" > "$KEYS_DIR/orca-archive-keyring.gpg"
[[ -s "$KEYS_DIR/orca-archive-keyring.gpg" ]] || die "dearmored keyring is empty"

gpg_sign() {
  local dst="$1" src="$2"; shift 2
  printf '%s' "${LINUX_REPO_GPG_PASSPHRASE:-}" | \
    gpg --batch --yes --homedir "$GNUPGHOME" --pinentry-mode loopback --passphrase-fd 0 \
    --digest-algo SHA256 "$@" --local-user "$KEY_FPR" --output "$dst" "$src"
}
gpg_verify_validsig() {
  local sig="$1" data="${2:-}" out="$GNUPGHOME/verify.status"
  if [[ -n "$data" ]]; then
    gpg --batch --homedir "$GNUPGHOME" --status-fd 1 --verify "$sig" "$data" > "$out" 2>/dev/null
  else
    gpg --batch --homedir "$GNUPGHOME" --status-fd 1 --verify "$sig" > "$out" 2>/dev/null
  fi
  awk -v k="$KEY_FPR" '$1=="[GNUPG:]" && $2=="VALIDSIG" && ($3==k || $12==k) { ok=1 } END { exit !ok }' "$out" || \
    die "GPG VALIDSIG check failed for $sig (expected $KEY_FPR)"
}
s3_list() {
  retry 5 aws s3api list-objects-v2 --bucket "$BUCKET" --prefix "$1" --endpoint-url "$R2_ENDPOINT" --output json > "$2"
  [[ -s "$2" ]] || printf '{}\n' > "$2"
}

# 4. APT repository generation: merge stanzas (keep newest 5, non-regression), by-hash, Release, InRelease.
cp "$DL_DIR/$DEB_AMD64" "$APT_POOL/$DEB_AMD64"
cp "$DL_DIR/$DEB_ARM64" "$APT_POOL/$DEB_ARM64"
for arch in amd64 arm64; do
  deb_name="$DEB_AMD64"; [[ "$arch" == "arm64" ]] && deb_name="$DEB_ARM64"
  prev_pkg="$WORK_DIR/prev-packages-$arch"; new_stanza="$WORK_DIR/new-stanza-$arch"
  rm -f "$prev_pkg" "$new_stanza"
  if [[ "$HAS_R2_CREDS" == "1" ]]; then
    apt_key="apt/dists/stable/main/binary-$arch/Packages"
    s3_list "$apt_key" "$WORK_DIR/apt-list-$arch.json"
    if jq -e --arg k "$apt_key" '(.Contents // []) | any(.Key == $k)' "$WORK_DIR/apt-list-$arch.json" >/dev/null; then
      retry 5 aws s3 cp "s3://$BUCKET/$apt_key" "$prev_pkg" --endpoint-url "$R2_ENDPOINT" --only-show-errors
    fi
  fi
  if command -v dpkg-scanpackages >/dev/null 2>&1; then
    scan_dir="$WORK_DIR/scan-$arch"; rm -rf "$scan_dir"; mkdir -p "$scan_dir/pool/main/o/orca-ide"
    ln -s "$APT_POOL/$deb_name" "$scan_dir/pool/main/o/orca-ide/$deb_name"
    (cd "$scan_dir" && dpkg-scanpackages --multiversion "pool/main/o/orca-ide" /dev/null 2>/dev/null) > "$new_stanza"
    rm -rf "$scan_dir"
    [[ -s "$new_stanza" ]] || die "dpkg-scanpackages produced empty stanza for $deb_name"
  fi
  python3 - "$APT_POOL/$deb_name" "pool/main/o/orca-ide/$deb_name" "$new_stanza" "$prev_pkg" \
    "$APT_DIST/main/binary-$arch/Packages" "$VERSION" "$arch" "$APT_KEEP" "$ALLOW_BACKFILL" <<'PY'
import gzip, hashlib, io, lzma, os, re, sys, tarfile
deb_p, rel_p, stanza_p, prev_p, out_p, ver, arch, keep_n, backfill = (
    sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6], sys.argv[7], int(sys.argv[8]), sys.argv[9] == '1'
)
def sv(v):
    m = re.match(r'^(\d+)\.(\d+)\.(\d+)$', v.split(':', 1)[-1].split('-', 1)[0])
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), v) if m else (-1, -1, -1, v)
def parse_stanzas(txt):
    res = []
    for b in re.split(r'\r?\n\r?\n+', txt.strip()):
        if not b.strip(): continue
        p = v = a = None
        for l in b.splitlines():
            if l.startswith('Package:'): p = l.split(':', 1)[1].strip()
            elif l.startswith('Version:'): v = l.split(':', 1)[1].strip()
            elif l.startswith('Architecture:'): a = l.split(':', 1)[1].strip()
        if p and v: res.append((p, v, a, b.strip()))
    return res
if not (os.path.exists(stanza_p) and os.path.getsize(stanza_p) > 0):
    raw = open(deb_p, 'rb').read()
    if raw[:8] != b'!<arch>\n': sys.exit(f"{deb_p}: not an ar archive")
    pos, ctrl = 8, None
    while pos + 60 <= len(raw):
        name = raw[pos:pos+16].decode('ascii', 'replace').strip().rstrip('/')
        sz = int(raw[pos+48:pos+58].decode('ascii', 'replace').strip()); pos += 60
        data = raw[pos:pos+sz]; pos += sz + (sz % 2)
        if name in ('control.tar', 'control.tar.gz', 'control.tar.xz'): ctrl = (name, data); break
    if not ctrl: sys.exit(f"{deb_p}: missing control.tar")
    tb = gzip.decompress(ctrl[1]) if ctrl[0].endswith('.gz') else (lzma.decompress(ctrl[1]) if ctrl[0].endswith('.xz') else ctrl[1])
    ctxt = None
    with tarfile.open(fileobj=io.BytesIO(tb), mode='r:') as tf:
        for m in tf.getmembers():
            if m.name.lstrip('./') == 'control': ctxt = tf.extractfile(m).read().decode('utf-8', 'replace').rstrip('\r\n'); break
    if not ctxt: sys.exit(f"{deb_p}: control missing")
    stanza_txt = "\n".join([
        ctxt, f"Filename: {rel_p}", f"Size: {len(raw)}",
        f"MD5sum: {hashlib.md5(raw).hexdigest()}", f"SHA1: {hashlib.sha1(raw).hexdigest()}",
        f"SHA256: {hashlib.sha256(raw).hexdigest()}", f"SHA512: {hashlib.sha512(raw).hexdigest()}",
    ])
else:
    stanza_txt = open(stanza_p, encoding='utf-8').read()
new_s = parse_stanzas(stanza_txt)
if len(new_s) != 1: sys.exit(f"expected 1 stanza for {arch}, got {len(new_s)}")
np, nv, na, nb = new_s[0]
if na != arch or nv.split('-', 1)[0] != ver: sys.exit(f"stanza mismatch: arch={na} ver={nv}")
existing = parse_stanzas(open(prev_p, encoding='utf-8').read()) if os.path.exists(prev_p) else []
same_pkg = [s for s in existing if s[0] == np]
if same_pkg and not backfill:
    max_v = max(same_pkg, key=lambda s: sv(s[1]))[1]
    if sv(nv) < sv(max_v): sys.exit(f"refusing to regress live APT binary-{arch} version {max_v} with older release {nv}")
merged = {(p, v): b for p, v, _, b in existing}; merged[(np, nv)] = nb
grouped = {}
for (p, v), b in merged.items(): grouped.setdefault(p, []).append((v, b))
blocks = [b for p in sorted(grouped) for _, b in sorted(grouped[p], key=lambda x: sv(x[0]), reverse=True)[:keep_n]]
open(out_p, 'w', encoding='utf-8').write("\n\n".join(blocks) + "\n")
PY
  gzip -9 -n -c "$APT_DIST/main/binary-$arch/Packages" > "$APT_DIST/main/binary-$arch/Packages.gz"
done

python3 - "$APT_DIST" <<'PY'
import hashlib, os, shutil, sys, time
dist = sys.argv[1]; s256, s512 = [], []
for arch in ('amd64', 'arm64'):
    bdir = os.path.join(dist, 'main', f'binary-{arch}')
    for fn in ('Packages', 'Packages.gz'):
        fp = os.path.join(bdir, fn); data = open(fp, 'rb').read(); rel = f'main/binary-{arch}/{fn}'
        for alg, rows in (('SHA256', s256), ('SHA512', s512)):
            dig = hashlib.new(alg.lower(), data).hexdigest()
            rows.append(f' {dig} {len(data):16d} {rel}')
            bh = os.path.join(bdir, 'by-hash', alg); os.makedirs(bh, exist_ok=True)
            shutil.copyfile(fp, os.path.join(bh, dig))
hdr = [
    'Origin: Orca', 'Label: Orca', 'Suite: stable', 'Codename: stable',
    'Components: main', 'Architectures: amd64 arm64', 'Acquire-By-Hash: yes',
    'Date: ' + time.strftime('%a, %d %b %Y %H:%M:%S UTC', time.gmtime()),
    'SHA256:', *s256, 'SHA512:', *s512,
]
open(os.path.join(dist, 'Release'), 'w', encoding='utf-8').write('\n'.join(hdr) + '\n')
PY
gpg_sign "$APT_DIST/Release.gpg" "$APT_DIST/Release" --detach-sign --armor
gpg_sign "$APT_DIST/InRelease" "$APT_DIST/Release" --clearsign
gpg_verify_validsig "$APT_DIST/Release.gpg" "$APT_DIST/Release"
gpg_verify_validsig "$APT_DIST/InRelease"
log "staged and verified signed APT repository"

# 5. RPM signing & repository generation (sign copies, retain newest 5, createrepo_c, sign repomd.xml).
cp "$DL_DIR/$RPM_X64" "$RPM_PKG/$RPM_X64"
cp "$DL_DIR/$RPM_ARM64" "$RPM_PKG/$RPM_ARM64"
RPM_GPG_EXTRA="--batch --yes --pinentry-mode loopback"
if [[ -n "${LINUX_REPO_GPG_PASSPHRASE:-}" ]]; then
  (umask 077; printf '%s' "$LINUX_REPO_GPG_PASSPHRASE" > "$GNUPGHOME/rpm-pass")
  RPM_GPG_EXTRA="$RPM_GPG_EXTRA --passphrase-file $GNUPGHOME/rpm-pass"
fi
for r in "$RPM_X64" "$RPM_ARM64"; do
  GNUPGHOME="$GNUPGHOME" rpmsign --addsign --key-id "$KEY_FPR" \
    --define "_gpg_path $GNUPGHOME" --define "_gpg_name $KEY_FPR" \
    --define "_gpg_digest_algo sha256" --define "_gpg_sign_cmd_extra_args $RPM_GPG_EXTRA" \
    "$RPM_PKG/$r"
done
rm -f "$GNUPGHOME/rpm-pass"

rpm --dbpath "$RPMDB_DIR" --import "$KEYS_DIR/orca-archive-keyring.asc"
for r in "$RPM_X64" "$RPM_ARM64"; do
  out="$(rpm --dbpath "$RPMDB_DIR" --checksig "$RPM_PKG/$r")"
  if grep -qi 'NOT OK' <<<"$out" || ! grep -q 'digests signatures OK' <<<"$out"; then
    die "rpm --checksig failed for $r: $out"
  fi
done

if [[ "$HAS_R2_CREDS" == "1" ]]; then
  s3_list "rpm/stable/packages/" "$WORK_DIR/rpm-list.json"
  PRIOR_RPMS="$(python3 - "$WORK_DIR/rpm-list.json" "$VERSION" "$RPM_KEEP" "$ALLOW_BACKFILL" <<'PY'
import json, re, sys
items = (json.load(open(sys.argv[1])).get('Contents') or [])
ver, keep_n, backfill = sys.argv[2], int(sys.argv[3]), sys.argv[4] == '1'
pat = re.compile(r'^rpm/stable/packages/orca-ide-(\d+\.\d+\.\d+)\.(x86_64|aarch64)\.rpm$')
sv = lambda v: tuple(int(x) for x in v.split('.'))
by_v = {}
for o in items:
    m = pat.match(o.get('Key', ''))
    if m: by_v.setdefault(m.group(1), []).append(o['Key'])
if by_v and not backfill and sv(ver) < sv(max(by_v, key=sv)):
    sys.exit(f"refusing to regress live RPM version {max(by_v, key=sv)} with older release {ver}")
top = sorted(set(by_v) | {ver}, key=sv, reverse=True)[:keep_n]
if ver not in top: sys.exit(f"version {ver} is older than newest {keep_n} live RPM releases")
for v in top:
    if v != ver:
        for k in sorted(by_v[v]): print(k)
PY
  )"
  while IFS= read -r rk; do
    [[ -n "$rk" ]] || continue
    retry 5 aws s3 cp "s3://$BUCKET/$rk" "$RPM_PKG/$(basename "$rk")" --endpoint-url "$R2_ENDPOINT" --only-show-errors
  done <<<"$PRIOR_RPMS"
fi

createrepo_c --unique-md-filenames --general-compress-type=gz --no-database "$RPM_DIR"
gpg_sign "$RPM_DIR/repodata/repomd.xml.asc" "$RPM_DIR/repodata/repomd.xml" --detach-sign --armor
gpg_verify_validsig "$RPM_DIR/repodata/repomd.xml.asc" "$RPM_DIR/repodata/repomd.xml"
log "staged and verified signed RPM repository"

# 6. Bottom-up atomic R2 upload (immutable objects first, mutable root pointers LAST).
KEEP_KEYS=()
upload_obj() {
  local src="$1" key="$2" cache="$3" ctype="$4"
  if [[ "$DRY_RUN" == "1" ]]; then
    log "[dry-run] upload $key (cache=$cache, type=$ctype)"; return 0
  fi
  retry 5 aws s3 cp "$src" "s3://$BUCKET/$key" --endpoint-url "$R2_ENDPOINT" \
    --content-type "$ctype" --cache-control "$cache" --only-show-errors
  log "uploaded $PUBLIC_BASE/$key"
}

upload_obj "$KEYS_DIR/orca-archive-keyring.asc" "keys/orca-archive-keyring.asc" "public, max-age=3600" "application/pgp-keys"
upload_obj "$KEYS_DIR/orca-archive-keyring.gpg" "keys/orca-archive-keyring.gpg" "public, max-age=3600" "application/octet-stream"

upload_obj "$APT_POOL/$DEB_AMD64" "apt/pool/main/o/orca-ide/$DEB_AMD64" "public, max-age=31536000, immutable" "application/vnd.debian.binary-package"
upload_obj "$APT_POOL/$DEB_ARM64" "apt/pool/main/o/orca-ide/$DEB_ARM64" "public, max-age=31536000, immutable" "application/vnd.debian.binary-package"
for arch in amd64 arm64; do
  for alg in SHA256 SHA512; do
    for f in "$APT_DIST/main/binary-$arch/by-hash/$alg"/*; do
      [[ -f "$f" ]] || continue
      k="apt/dists/stable/main/binary-$arch/by-hash/$alg/$(basename "$f")"
      KEEP_KEYS+=("$k")
      upload_obj "$f" "$k" "public, max-age=31536000, immutable" "application/octet-stream"
    done
  done
done
for arch in amd64 arm64; do
  upload_obj "$APT_DIST/main/binary-$arch/Packages" "apt/dists/stable/main/binary-$arch/Packages" "public, max-age=60" "text/plain; charset=utf-8"
  upload_obj "$APT_DIST/main/binary-$arch/Packages.gz" "apt/dists/stable/main/binary-$arch/Packages.gz" "public, max-age=60" "application/gzip"
done
upload_obj "$APT_DIST/Release" "apt/dists/stable/Release" "public, max-age=60" "text/plain; charset=utf-8"
upload_obj "$APT_DIST/Release.gpg" "apt/dists/stable/Release.gpg" "public, max-age=60" "application/pgp-signature"
upload_obj "$APT_DIST/InRelease" "apt/dists/stable/InRelease" "public, max-age=60" "text/plain; charset=utf-8"

upload_obj "$RPM_PKG/$RPM_X64" "rpm/stable/packages/$RPM_X64" "public, max-age=31536000, immutable" "application/x-rpm"
upload_obj "$RPM_PKG/$RPM_ARM64" "rpm/stable/packages/$RPM_ARM64" "public, max-age=31536000, immutable" "application/x-rpm"
for f in "$RPM_DIR/repodata"/*; do
  [[ -f "$f" ]] || continue
  base="$(basename "$f")"
  [[ "$base" == "repomd.xml" || "$base" == "repomd.xml.asc" ]] && continue
  k="rpm/stable/repodata/$base"; KEEP_KEYS+=("$k")
  ctype="application/octet-stream"; [[ "$base" == *.gz ]] && ctype="application/gzip"
  upload_obj "$f" "$k" "public, max-age=31536000, immutable" "$ctype"
done
upload_obj "$RPM_DIR/repodata/repomd.xml.asc" "rpm/stable/repodata/repomd.xml.asc" "public, max-age=60" "application/pgp-signature"
upload_obj "$RPM_DIR/repodata/repomd.xml" "rpm/stable/repodata/repomd.xml" "public, max-age=60" "application/xml"

# 7. Best-effort prune (>7d stale metadata, packages beyond newest 10; never s3 sync --delete).
prune_stale() {
  local keep_f="$WORK_DIR/keep.txt"
  printf '%s\n' "${KEEP_KEYS[@]}" > "$keep_f"
  for pfx in "apt/dists/stable/main/binary-amd64/by-hash/" "apt/dists/stable/main/binary-arm64/by-hash/" \
             "rpm/stable/repodata/" "apt/pool/main/o/orca-ide/" "rpm/stable/packages/"; do
    local lf="$WORK_DIR/prune-$(printf '%s' "$pfx" | tr '/.' '__').json"
    s3_list "$pfx" "$lf"
    mapfile -t del < <(python3 - "$lf" "$pfx" "$keep_f" "$VERSION" "$PRUNE_DAYS" "$POOL_KEEP" <<'PY'
import datetime, json, re, sys
items = json.load(open(sys.argv[1])).get('Contents') or []
pfx, keep, ver, days, pkeep = sys.argv[2], {l.strip() for l in open(sys.argv[3]) if l.strip()}, sys.argv[4], int(sys.argv[5]), int(sys.argv[6])
cutoff = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=days)
if pfx.endswith('by-hash/') or pfx == 'rpm/stable/repodata/':
    prot = {'rpm/stable/repodata/repomd.xml', 'rpm/stable/repodata/repomd.xml.asc'}
    for o in items:
        k, ts = o.get('Key', ''), o.get('LastModified', '').replace('Z', '+00:00')
        if k in keep or k in prot or not ts: continue
        try:
            dt = datetime.datetime.fromisoformat(ts)
            if (dt if dt.tzinfo else dt.replace(tzinfo=datetime.timezone.utc)) < cutoff: print(k)
        except ValueError: pass
else:
    pat = re.compile(r'^apt/pool/main/o/orca-ide/orca-ide_(\d+\.\d+\.\d+)_(amd64|arm64)\.deb$' if pfx.startswith('apt/') else r'^rpm/stable/packages/orca-ide-(\d+\.\d+\.\d+)\.(x86_64|aarch64)\.rpm$')
    by_v = {}
    for o in items:
        m = pat.match(o.get('Key', ''))
        if m: by_v.setdefault(m.group(1), []).append(o['Key'])
    keep_v = set(sorted(by_v, key=lambda v: tuple(int(x) for x in v.split('.')), reverse=True)[:pkeep]) | {ver}
    for v, ks in by_v.items():
        if v not in keep_v:
            for k in sorted(ks): print(k)
PY
    )
    for dk in "${del[@]}"; do
      [[ -n "$dk" ]] || continue
      aws s3 rm "s3://$BUCKET/$dk" --endpoint-url "$R2_ENDPOINT" --only-show-errors && log "pruned $dk"
    done
  done
}
if [[ "$DRY_RUN" != "1" && "$HAS_R2_CREDS" == "1" ]]; then
  prune_stale || warn "stale object pruning failed (non-fatal)"
fi
log "done publishing signed APT and RPM repositories for $TAG"

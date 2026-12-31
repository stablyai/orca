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
KEYRING_GPG_PATH="${KEYRING_GPG_PATH:-$REPO_ROOT/resources/linux/packaging/orca-archive-keyring.gpg}"

APT_KEEP=5; RPM_KEEP=5; POOL_KEEP=10; PRUNE_DAYS=7; EXPIRY_WARN_DAYS=90
RETRY_DELAY="${RETRY_DELAY:-3}"; RETRY_ATTEMPTS_S3="${RETRY_ATTEMPTS_S3:-5}"
TAG=""; DRY_RUN=0; WORK_DIR=""; LOCAL_DIR=""; ALLOW_BACKFILL=0

log() { printf '[linux-repos] %s\n' "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }
warn() {
  log "WARNING: $*"
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then printf '::warning::%s\n' "$*"; fi
}
sha256_of() {
  command -v sha256sum >/dev/null 2>&1 && sha256sum "$1" | cut -d' ' -f1 || shasum -a 256 "$1" | cut -d' ' -f1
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
command -v dpkg-scanpackages >/dev/null 2>&1 || die "dpkg-scanpackages is required (install dpkg-dev)"

WORK_DIR="${WORK_DIR:-${TMPDIR:-/tmp}/orca-linux-repos/$TAG}"
mkdir -p "$WORK_DIR"
PREV_ROOTS="$WORK_DIR/prev-roots"; rm -rf "$PREV_ROOTS"; mkdir -p "$PREV_ROOTS"
GNUPGHOME="$(mktemp -d "${TMPDIR:-/tmp}/orca-linux-gpg-XXXXXX")"; chmod 700 "$GNUPGHOME"
RPMDB_DIR="$(mktemp -d "${TMPDIR:-/tmp}/orca-linux-rpmdb-XXXXXX")"

PROMOTING_REPO=""; CLEANED_UP=0
restore_root_set() {
  local label="$1" guard="$2"; shift 2
  log "restoring previous $label root metadata after interrupted promotion"
  if [[ -f "$PREV_ROOTS/$guard" ]]; then
    for spec in "$@"; do
      local k="${spec%%|*}" ct="${spec#*|}"
      [[ -f "$PREV_ROOTS/$k" ]] && aws s3 cp "$PREV_ROOTS/$k" "s3://$BUCKET/$k" \
        --endpoint-url "$R2_ENDPOINT" --content-type "$ct" --cache-control "public, max-age=60" --only-show-errors || true
    done
  else
    for spec in "$@"; do
      aws s3 rm "s3://$BUCKET/${spec%%|*}" --endpoint-url "$R2_ENDPOINT" --only-show-errors || true
    done
  fi
}
cleanup() {
  [[ "$CLEANED_UP" == "1" ]] && return 0
  CLEANED_UP=1
  local repo="$PROMOTING_REPO"; PROMOTING_REPO=""
  if [[ -n "$repo" && "$DRY_RUN" != "1" && "$HAS_R2_CREDS" == "1" ]]; then
    set +e
    if [[ "$repo" == "apt" ]]; then
      restore_root_set APT "apt/dists/stable/InRelease" \
        "apt/dists/stable/main/binary-amd64/Packages|text/plain; charset=utf-8" \
        "apt/dists/stable/main/binary-amd64/Packages.gz|application/gzip" \
        "apt/dists/stable/main/binary-arm64/Packages|text/plain; charset=utf-8" \
        "apt/dists/stable/main/binary-arm64/Packages.gz|application/gzip" \
        "apt/dists/stable/Release|text/plain; charset=utf-8" \
        "apt/dists/stable/Release.gpg|application/pgp-signature" \
        "apt/dists/stable/InRelease|text/plain; charset=utf-8"
    elif [[ "$repo" == "rpm" ]]; then
      restore_root_set RPM "rpm/stable/repodata/repomd.xml" \
        "rpm/stable/repodata/repomd.xml.asc|application/pgp-signature" \
        "rpm/stable/repodata/repomd.xml|application/xml"
    fi
  fi
  if [[ -d "${GNUPGHOME:-}" ]]; then
    gpgconf --homedir "$GNUPGHOME" --kill gpg-agent >/dev/null 2>&1 || true
    rm -rf "$GNUPGHOME"
  fi
  if [[ -d "${RPMDB_DIR:-}" ]]; then rm -rf "$RPMDB_DIR"; fi
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

retry() {
  local attempts="$1" n=1 delay="$RETRY_DELAY"; shift
  until "$@"; do
    (( n >= attempts )) && { log "giving up after $n attempts: $*"; return 1; }
    log "attempt $n failed, retrying in ${delay}s: $*"
    (( delay > 0 )) && sleep "$delay"
    n=$((n + 1)); delay=$(( delay < 60 ? delay * 2 : 60 ))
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
APT_DIR="$STAGE_DIR/apt"; APT_POOL="$APT_DIR/pool/main/o/orca-ide"; APT_DIST="$APT_DIR/dists/stable"
RPM_DIR="$STAGE_DIR/rpm/stable"; RPM_PKG="$RPM_DIR/packages"
mkdir -p "$KEYS_DIR" "$APT_POOL" "$APT_DIST/main/binary-amd64" "$APT_DIST/main/binary-arm64" "$RPM_PKG"

# 1. Fetch or locate release assets and strictly verify manifests (unique keys, exact size + SHA-512).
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
import base64, hashlib, os, sys, yaml
ver, d = sys.argv[1], sys.argv[2]
class StrictLoader(yaml.SafeLoader): pass
def unique_map(loader, node, deep=False):
    out = {}
    for kn, vn in node.value:
        k = loader.construct_object(kn, deep=deep)
        if not isinstance(k, str) or not k or k in out:
            raise ValueError(f"duplicate or empty key '{k}'")
        out[k] = loader.construct_object(vn, deep=deep)
    return out
StrictLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, unique_map)
def parse_manifest(path):
    try:
        with open(path, encoding='utf-8') as fh:
            data = yaml.load(fh, Loader=StrictLoader)
    except (yaml.YAMLError, ValueError) as exc:
        sys.exit(f"{path}: invalid YAML manifest: {exc}")
    if not isinstance(data, dict) or not isinstance(data.get('version'), str) or not isinstance(data.get('files'), list):
        sys.exit(f"{path}: manifest must contain string 'version' and list 'files'")
    files = {}
    for it in data['files']:
        if not isinstance(it, dict) or not isinstance(it.get('url'), str):
            sys.exit(f"{path}: malformed files entry")
        base = os.path.basename(it['url'])
        if not base or base in files:
            sys.exit(f"{path}: missing or duplicate url entry '{base}'")
        files[base] = it
    return data['version'], files
for m, names in ((sys.argv[3], sys.argv[4:6]), (sys.argv[6], sys.argv[7:9])):
    mver, files = parse_manifest(os.path.join(d, m))
    if mver != ver: sys.exit(f"{m}: version '{mver}' != '{ver}'")
    for name in names:
        e = files.get(name) or sys.exit(f"{m}: missing entry for {name}")
        sz, want = e.get('size'), e.get('sha512')
        if type(sz) is not int or sz < 0: sys.exit(f"{m}: invalid size for {name}")
        p = os.path.join(d, name)
        if os.path.getsize(p) != sz: sys.exit(f"{name}: size mismatch against {m}")
        h = hashlib.sha512()
        with open(p, 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''): h.update(chunk)
        if not isinstance(want, str) or base64.b64encode(h.digest()).decode() != want:
            sys.exit(f"{name}: sha512 mismatch against {m}")
PY

# 2. Debian 12 dpkg compatibility guard: refuse any .zst member in .deb archives.
for deb in "$DEB_AMD64" "$DEB_ARM64"; do
  members="$(ar t "$DL_DIR/$deb")" || die "failed to inspect ar members of $deb"
  zst="$(printf '%s\n' "$members" | grep -E '\.zst$' || true)"
  [[ -z "$zst" ]] || die "$deb contains zstd member(s) ($zst), incompatible with Debian 12 dpkg"
done

# 3. Import GPG key into isolated GNUPGHOME (no raw stderr), check expiry, enforce committed key pin.
(umask 077; printf '%s' "$LINUX_REPO_GPG_PRIVATE_KEY" > "$GNUPGHOME/import.key")
if ! printf '%s' "${LINUX_REPO_GPG_PASSPHRASE:-}" | \
  gpg --batch --yes --homedir "$GNUPGHOME" --pinentry-mode loopback --passphrase-fd 0 \
  --import "$GNUPGHOME/import.key" >/dev/null 2>/dev/null; then
  rm -f "$GNUPGHOME/import.key"
  die "GPG key import failed (check LINUX_REPO_GPG_PRIVATE_KEY and passphrase)"
fi
rm -f "$GNUPGHOME/import.key"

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
print(primaries[0]); print(",".join(f for f, _ in active))
for f, e in active:
    if e is not None and (e - now) // 86400 < warn_d:
        print(f"WARN:signing key {f} expires in {(e - now) // 86400} days (< {warn_d}d)")
PY
)"
KEY_FPR="$(printf '%s\n' "$KEY_INFO" | sed -n '1p')"
SIGNING_FPRS="$(printf '%s\n' "$KEY_INFO" | sed -n '2p')"
while IFS= read -r w; do [[ "$w" == WARN:* ]] && warn "${w#WARN:}"; done <<<"$KEY_INFO"
log "imported signing key $KEY_FPR"

[[ -s "$KEYRING_ASC_PATH" ]] || die "committed public keyring missing or empty: $KEYRING_ASC_PATH"
[[ -s "$KEYRING_GPG_PATH" ]] || die "committed binary keyring missing or empty: $KEYRING_GPG_PATH"
gpg --batch --homedir "$GNUPGHOME" --show-keys --with-colons "$KEYRING_ASC_PATH" > "$GNUPGHOME/kr.colons" 2>/dev/null || \
  die "failed to parse committed public keyring: $KEYRING_ASC_PATH"
awk -F: -v pf="$KEY_FPR" -v sf="$SIGNING_FPRS" '
  $1=="pub" || $1=="sub" { rec=$1; next }
  $1=="fpr" && rec!="" { all[$10]=1; if (rec=="pub") { pub[$10]=1; npub++ }; rec="" }
  END {
    if (npub != 1 || !(pf in pub)) { print "signing primary key does not match committed keyring" > "/dev/stderr"; exit 1 }
    n = split(sf, arr, ",")
    for (i=1; i<=n; i++) if (arr[i]!="" && !(arr[i] in all)) { print "signing subkey missing from committed keyring" > "/dev/stderr"; exit 1 }
  }
' "$GNUPGHOME/kr.colons"
gpg --batch --yes --homedir "$GNUPGHOME" --dearmor < "$KEYRING_ASC_PATH" > "$GNUPGHOME/asc-dearmored.gpg" 2>/dev/null || \
  die "failed to dearmor committed keyring: $KEYRING_ASC_PATH"
cmp -s "$GNUPGHOME/asc-dearmored.gpg" "$KEYRING_GPG_PATH" || \
  die "committed binary keyring does not match committed ASCII keyring"
gpg --batch --yes --homedir "$GNUPGHOME" --export "$KEY_FPR" > "$GNUPGHOME/derived.gpg" 2>/dev/null
[[ -s "$GNUPGHOME/derived.gpg" ]] && cmp -s "$GNUPGHOME/derived.gpg" "$KEYRING_GPG_PATH" || \
  die "key derived from LINUX_REPO_GPG_PRIVATE_KEY does not match committed binary keyring"
cp "$KEYRING_ASC_PATH" "$KEYS_DIR/orca-archive-keyring.asc"
cp "$KEYRING_GPG_PATH" "$KEYS_DIR/orca-archive-keyring.gpg"

gpg_sign() {
  local dst="$1" src="$2"; shift 2
  printf '%s' "${LINUX_REPO_GPG_PASSPHRASE:-}" | \
    gpg --batch --yes --homedir "$GNUPGHOME" --pinentry-mode loopback --passphrase-fd 0 \
    --digest-algo SHA256 "$@" --local-user "$KEY_FPR" --output "$dst" "$src"
}
gpg_verify_validsig() {
  local sig="$1" data="${2:-}" out="$GNUPGHOME/verify.status"
  local args=(--batch --homedir "$GNUPGHOME" --status-fd 1 --verify "$sig")
  [[ -n "$data" ]] && args+=("$data")
  gpg "${args[@]}" > "$out" 2>/dev/null || die "GPG VALIDSIG check failed for $sig (expected $KEY_FPR)"
  awk -v k="$KEY_FPR" '$1=="[GNUPG:]" && $2=="VALIDSIG" && ($3==k || $12==k) { ok=1 } END { exit !ok }' "$out" || \
    die "GPG VALIDSIG check failed for $sig (expected $KEY_FPR)"
}
s3_list() {
  retry "$RETRY_ATTEMPTS_S3" aws s3api list-objects-v2 --bucket "$BUCKET" --prefix "$1" --endpoint-url "$R2_ENDPOINT" --output json > "$2"
  [[ -s "$2" ]] || printf '{}\n' > "$2"
}
s3_has_key() { jq -e --arg k "$2" '(.Contents // []) | any(.Key == $k)' "$1" >/dev/null; }
s3_get() {
  mkdir -p "$(dirname "$2")"
  retry "$RETRY_ATTEMPTS_S3" aws s3 cp "s3://$BUCKET/$1" "$2" --endpoint-url "$R2_ENDPOINT" --only-show-errors
}

declare -A SKIP_UPLOAD=()
KEEP_KEYS=()

# 4. APT repository generation: verify prior InRelease, check write-once pool, merge newest 5.
cp "$DL_DIR/$DEB_AMD64" "$APT_POOL/$DEB_AMD64"
cp "$DL_DIR/$DEB_ARM64" "$APT_POOL/$DEB_ARM64"

if [[ "$HAS_R2_CREDS" == "1" ]]; then
  s3_list "apt/pool/main/o/orca-ide/" "$WORK_DIR/apt-pool-list.json"
  for deb in "$DEB_AMD64" "$DEB_ARM64"; do
    k="apt/pool/main/o/orca-ide/$deb"
    if s3_has_key "$WORK_DIR/apt-pool-list.json" "$k"; then
      s3_get "$k" "$WORK_DIR/existing-$deb"
      [[ "$(sha256_of "$DL_DIR/$deb")" == "$(sha256_of "$WORK_DIR/existing-$deb")" ]] || \
        die "refusing to overwrite existing immutable DEB $k (SHA-256 mismatch)"
      SKIP_UPLOAD["$k"]=1
      log "immutable DEB already present with matching SHA-256: $k"
    fi
  done

  s3_list "apt/dists/stable/" "$WORK_DIR/apt-dist-list.json"
  for rk in apt/dists/stable/Release apt/dists/stable/Release.gpg apt/dists/stable/InRelease; do
    if s3_has_key "$WORK_DIR/apt-dist-list.json" "$rk"; then s3_get "$rk" "$PREV_ROOTS/$rk"; fi
  done
  if [[ -f "$PREV_ROOTS/apt/dists/stable/InRelease" ]]; then
    gpg_verify_validsig "$PREV_ROOTS/apt/dists/stable/InRelease"
    gpg --batch --yes --homedir "$GNUPGHOME" --output "$WORK_DIR/prev-inrelease.txt" \
      --decrypt "$PREV_ROOTS/apt/dists/stable/InRelease" 2>/dev/null || die "failed to extract verified InRelease"
    mapfile -t prev_apt_bh < <(awk '/^(SHA256|SHA512):$/ { s=substr($1,1,length($1)-1); next } /^[^ ]/ { s=""; next } s && NF>=3 { n=split($3,a,"/"); p=""; for(i=1;i<n;i++) p=p (i>1?"/":"") a[i]; print "apt/dists/stable/" p "/by-hash/" s "/" $1 }' "$WORK_DIR/prev-inrelease.txt")
    if (( ${#prev_apt_bh[@]} > 0 )); then KEEP_KEYS+=("${prev_apt_bh[@]}"); fi
  fi
fi

inrelease_sha256() {
  awk -v rel="$1" '/^SHA256:$/ { s=1; next } /^[^ ]/ { s=0; next } s && $3==rel { print $1; exit }' "$WORK_DIR/prev-inrelease.txt"
}

for arch in amd64 arm64; do
  deb_name="$DEB_AMD64"; [[ "$arch" == "arm64" ]] && deb_name="$DEB_ARM64"
  prev_pkg="$WORK_DIR/prev-packages-$arch"; new_stanza="$WORK_DIR/new-stanza-$arch"
  rm -f "$prev_pkg" "$new_stanza"
  if [[ "$HAS_R2_CREDS" == "1" ]]; then
    apt_rel="main/binary-$arch/Packages"; apt_key="apt/dists/stable/$apt_rel"
    if [[ -f "$WORK_DIR/prev-inrelease.txt" ]]; then
      prev_sha="$(inrelease_sha256 "$apt_rel")"
      [[ "$prev_sha" =~ ^[0-9a-f]{64}$ ]] || die "prior InRelease missing valid SHA256 for $apt_rel"
      bh_key="apt/dists/stable/main/binary-$arch/by-hash/SHA256/$prev_sha"
      if s3_has_key "$WORK_DIR/apt-dist-list.json" "$bh_key"; then
        s3_get "$bh_key" "$prev_pkg"
      elif s3_has_key "$WORK_DIR/apt-dist-list.json" "$apt_key"; then
        s3_get "$apt_key" "$prev_pkg"
      else
        die "prior InRelease references missing $bh_key and $apt_key"
      fi
      [[ "$(sha256_of "$prev_pkg")" == "$prev_sha" ]] || \
        die "prior $apt_rel failed SHA256 verification against signed InRelease"
      mkdir -p "$(dirname "$PREV_ROOTS/$apt_key")"; cp "$prev_pkg" "$PREV_ROOTS/$apt_key"
      gz_rel="main/binary-$arch/Packages.gz"; gz_key="apt/dists/stable/$gz_rel"
      gz_sha="$(inrelease_sha256 "$gz_rel")"
      gz_bh="apt/dists/stable/main/binary-$arch/by-hash/SHA256/$gz_sha"
      if [[ "$gz_sha" =~ ^[0-9a-f]{64}$ ]] && s3_has_key "$WORK_DIR/apt-dist-list.json" "$gz_bh"; then
        s3_get "$gz_bh" "$PREV_ROOTS/$gz_key"
        [[ "$(sha256_of "$PREV_ROOTS/$gz_key")" == "$gz_sha" ]] || \
          die "prior $gz_rel failed SHA256 verification against signed InRelease"
      elif [[ "$gz_sha" =~ ^[0-9a-f]{64}$ ]] && s3_has_key "$WORK_DIR/apt-dist-list.json" "$gz_key"; then
        s3_get "$gz_key" "$PREV_ROOTS/$gz_key"
        [[ "$(sha256_of "$PREV_ROOTS/$gz_key")" == "$gz_sha" ]] || gzip -9 -n -c "$prev_pkg" > "$PREV_ROOTS/$gz_key"
      else
        gzip -9 -n -c "$prev_pkg" > "$PREV_ROOTS/$gz_key"
      fi
    elif s3_has_key "$WORK_DIR/apt-dist-list.json" "$apt_key"; then
      log "ignoring leftover unverified $apt_key without signed InRelease"
    fi
  fi

  scan_dir="$WORK_DIR/scan-$arch"; rm -rf "$scan_dir"; mkdir -p "$scan_dir/pool/main/o/orca-ide"
  ln -s "$APT_POOL/$deb_name" "$scan_dir/pool/main/o/orca-ide/$deb_name"
  (cd "$scan_dir" && dpkg-scanpackages --multiversion "pool/main/o/orca-ide" /dev/null 2>/dev/null) > "$new_stanza"
  rm -rf "$scan_dir"
  [[ -s "$new_stanza" ]] || die "dpkg-scanpackages produced empty stanza for $deb_name"

  python3 - "$new_stanza" "$prev_pkg" "$WORK_DIR/prev-inrelease.txt" "$APT_DIST/main/binary-$arch/Packages" \
    "$VERSION" "$arch" "$APT_KEEP" "$ALLOW_BACKFILL" <<'PY'
import hashlib, os, re, sys
stanza_p, prev_p, inrel_p, out_p, ver, arch, keep_n, backfill = (
    sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6], int(sys.argv[7]), sys.argv[8] == '1'
)
if os.path.exists(prev_p) and os.path.exists(inrel_p):
    rel, data, want, sec = f'main/binary-{arch}/Packages', open(prev_p, 'rb').read(), {}, None
    for line in open(inrel_p, encoding='utf-8'):
        s = line.strip()
        if s in ('SHA256:', 'SHA512:'): sec = s[:-1]; continue
        if line and not line[0].isspace(): sec = None; continue
        if sec and s:
            p = s.split()
            if len(p) >= 3 and p[2] == rel: want[sec] = (p[0], int(p[1]))
    if 'SHA256' not in want: sys.exit(f"prior InRelease missing SHA256 for {rel}")
    for alg, (dig, sz) in want.items():
        if len(data) != sz or hashlib.new(alg.lower(), data).hexdigest() != dig:
            sys.exit(f"prior {rel} failed {alg} verification against signed InRelease")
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
new_s = parse_stanzas(open(stanza_p, encoding='utf-8').read())
if len(new_s) != 1: sys.exit(f"expected 1 stanza for {arch}, got {len(new_s)}")
np, nv, na, nb = new_s[0]
if np != 'orca-ide' or na != arch or ':' in nv or nv.split('-', 1)[0] != ver:
    sys.exit(f"DEB identity mismatch: package={np} arch={na} ver={nv} (expected orca-ide/{arch}/{ver})")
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
  while IFS= read -r fn; do [[ -n "$fn" ]] && KEEP_KEYS+=("apt/$fn"); done < <(awk '/^Filename:/ { print $2 }' "$APT_DIST/main/binary-$arch/Packages")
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

# 5. RPM verification, write-once reuse/signing, verified per-arch history, createrepo_c.
rpm --dbpath "$RPMDB_DIR" --import "$KEYS_DIR/orca-archive-keyring.asc"
verify_rpm_identity() {
  local file="$1" exp_ver="$2" exp_arch="$3" meta name ver arch
  meta="$(rpm --dbpath "$RPMDB_DIR" -qp --nosignature --qf '%{NAME}\t%{VERSION}\t%{ARCH}\n' "$file" 2>/dev/null)" || \
    die "failed to query RPM metadata for $(basename "$file")"
  IFS=$'\t' read -r name ver arch <<<"$meta"
  [[ "$name" == "orca-ide" && "$ver" == "$exp_ver" && "$arch" == "$exp_arch" ]] || \
    die "RPM identity mismatch for $(basename "$file"): got $name/$ver/$arch (expected orca-ide/$exp_ver/$exp_arch)"
}
verify_rpm_checksig() {
  local file="$1" out
  out="$(rpm --dbpath "$RPMDB_DIR" --checksig "$file" 2>&1)" || die "rpm --checksig failed for $(basename "$file"): $out"
  if grep -qi 'NOT OK' <<<"$out" || ! grep -q 'digests signatures OK' <<<"$out"; then
    die "rpm --checksig failed for $(basename "$file"): $out"
  fi
}
verify_rpm_digests() {
  local file="$1" out
  out="$(rpm --dbpath "$RPMDB_DIR" --checksig --nosignature "$file" 2>&1)" || die "rpm digest check failed for $(basename "$file"): $out"
  if grep -qi 'NOT OK' <<<"$out" || ! grep -q 'digests OK' <<<"$out"; then
    die "rpm digest check failed for $(basename "$file"): $out"
  fi
}
rpm_content_digest() {
  local file="$1" dig
  dig="$(rpm --dbpath "$RPMDB_DIR" -qp --nosignature --qf '%{SHA256HEADER}:%{PAYLOADDIGEST}\n' "$file" 2>/dev/null)" || \
    die "failed to query RPM content digest for $(basename "$file")"
  [[ "$dig" =~ ^[0-9a-fA-F]{64}:[0-9a-fA-F]{64}$ ]] || \
    die "missing or invalid RPM content digest for $(basename "$file"): $dig"
  printf '%s\n' "${dig,,}"
}

verify_rpm_identity "$DL_DIR/$RPM_X64" "$VERSION" "x86_64"
verify_rpm_identity "$DL_DIR/$RPM_ARM64" "$VERSION" "aarch64"

PRIOR_RPMS=""
if [[ "$HAS_R2_CREDS" == "1" ]]; then
  s3_list "rpm/stable/repodata/" "$WORK_DIR/rpm-repodata-list.json"
  for rk in rpm/stable/repodata/repomd.xml rpm/stable/repodata/repomd.xml.asc; do
    if s3_has_key "$WORK_DIR/rpm-repodata-list.json" "$rk"; then s3_get "$rk" "$PREV_ROOTS/$rk"; fi
  done
  if [[ -f "$PREV_ROOTS/rpm/stable/repodata/repomd.xml" ]]; then
    [[ -f "$PREV_ROOTS/rpm/stable/repodata/repomd.xml.asc" ]] || die "prior repomd.xml exists without repomd.xml.asc"
    gpg_verify_validsig "$PREV_ROOTS/rpm/stable/repodata/repomd.xml.asc" "$PREV_ROOTS/rpm/stable/repodata/repomd.xml"
    mapfile -t prev_rpm_md < <(python3 -c 'import sys,xml.etree.ElementTree as ET;[print("rpm/stable/"+e.attrib["href"].lstrip("/")) for e in ET.parse(sys.argv[1]).getroot().iter() if e.tag.endswith("location") and e.attrib.get("href")]' "$PREV_ROOTS/rpm/stable/repodata/repomd.xml")
    if (( ${#prev_rpm_md[@]} > 0 )); then KEEP_KEYS+=("${prev_rpm_md[@]}"); fi
  fi
  s3_list "rpm/stable/packages/" "$WORK_DIR/rpm-list.json"
  PRIOR_RPMS="$(python3 - "$WORK_DIR/rpm-list.json" "$VERSION" "$RPM_KEEP" "$ALLOW_BACKFILL" <<'PY'
import json, re, sys
items = (json.load(open(sys.argv[1])).get('Contents') or [])
ver, keep_n, backfill = sys.argv[2], int(sys.argv[3]), sys.argv[4] == '1'
pat = re.compile(r'^rpm/stable/packages/orca-ide-(\d+\.\d+\.\d+)\.(x86_64|aarch64)\.rpm$')
sv = lambda v: tuple(int(x) for x in v.split('.'))
by_arch = {'x86_64': {}, 'aarch64': {}}
for o in items:
    m = pat.match(o.get('Key', ''))
    if m: by_arch[m.group(2)][m.group(1)] = o['Key']
for arch in ('x86_64', 'aarch64'):
    vers = by_arch[arch]
    if vers and not backfill and sv(ver) < sv(max(vers, key=sv)):
        sys.exit(f"refusing to regress live RPM {arch} version {max(vers, key=sv)} with older release {ver}")
    top = sorted(set(vers) | {ver}, key=sv, reverse=True)[:keep_n]
    if ver not in top: sys.exit(f"version {ver} is older than newest {keep_n} live RPM {arch} releases")
    for v in top:
        if v != ver: print(f"{v}\t{arch}\t{vers[v]}")
PY
  )"
fi

RPM_GPG_EXTRA="--batch --yes --pinentry-mode loopback"
if [[ -n "${LINUX_REPO_GPG_PASSPHRASE:-}" ]]; then
  (umask 077; printf '%s' "$LINUX_REPO_GPG_PASSPHRASE" > "$GNUPGHOME/rpm-pass")
  RPM_GPG_EXTRA="$RPM_GPG_EXTRA --passphrase-file $GNUPGHOME/rpm-pass"
fi
for spec in "x86_64|$RPM_X64" "aarch64|$RPM_ARM64"; do
  arch="${spec%%|*}"; r="${spec#*|}"
  k="rpm/stable/packages/$r"
  if [[ "$HAS_R2_CREDS" == "1" ]] && s3_has_key "$WORK_DIR/rpm-list.json" "$k"; then
    s3_get "$k" "$RPM_PKG/$r"
    verify_rpm_checksig "$RPM_PKG/$r"
    verify_rpm_identity "$RPM_PKG/$r" "$VERSION" "$arch"
    verify_rpm_digests "$DL_DIR/$r"
    dl_dig="$(rpm_content_digest "$DL_DIR/$r")"
    r2_dig="$(rpm_content_digest "$RPM_PKG/$r")"
    [[ "$dl_dig" == "$r2_dig" ]] || die "refusing to reuse conflicting immutable RPM $k (unsigned content digest mismatch)"
    SKIP_UPLOAD["$k"]=1
    log "reusing verified immutable RPM: $k"
  else
    cp "$DL_DIR/$r" "$RPM_PKG/$r"
    GNUPGHOME="$GNUPGHOME" rpmsign --addsign --key-id "$KEY_FPR" \
      --define "_gpg_path $GNUPGHOME" --define "_gpg_name $KEY_FPR" \
      --define "_gpg_digest_algo sha256" --define "_gpg_sign_cmd_extra_args $RPM_GPG_EXTRA" \
      "$RPM_PKG/$r"
    verify_rpm_checksig "$RPM_PKG/$r"
    verify_rpm_identity "$RPM_PKG/$r" "$VERSION" "$arch"
  fi
done
rm -f "$GNUPGHOME/rpm-pass"

if [[ "$HAS_R2_CREDS" == "1" && -n "$PRIOR_RPMS" ]]; then
  while IFS=$'\t' read -r pver parch rk; do
    [[ -n "$rk" ]] || continue
    dst="$RPM_PKG/$(basename "$rk")"
    s3_get "$rk" "$dst"
    verify_rpm_checksig "$dst"
    verify_rpm_identity "$dst" "$pver" "$parch"
  done <<<"$PRIOR_RPMS"
fi
for f in "$RPM_PKG"/*.rpm; do if [[ -f "$f" ]]; then KEEP_KEYS+=("rpm/stable/packages/$(basename "$f")"); fi; done

createrepo_c --unique-md-filenames --general-compress-type=gz --no-database "$RPM_DIR"
gpg_sign "$RPM_DIR/repodata/repomd.xml.asc" "$RPM_DIR/repodata/repomd.xml" --detach-sign --armor
gpg_verify_validsig "$RPM_DIR/repodata/repomd.xml.asc" "$RPM_DIR/repodata/repomd.xml"
log "staged and verified signed RPM repository"

# 6. Bottom-up atomic R2 upload (immutable objects first, mutable root pointers LAST with rollback).
upload_obj() {
  local src="$1" key="$2" cache="$3" ctype="$4"
  [[ -n "${SKIP_UPLOAD[$key]:-}" ]] && { log "skipping unchanged immutable object $key"; return 0; }
  [[ "$DRY_RUN" == "1" ]] && { log "[dry-run] upload $key (cache=$cache, type=$ctype)"; return 0; }
  retry "$RETRY_ATTEMPTS_S3" aws s3 cp "$src" "s3://$BUCKET/$key" --endpoint-url "$R2_ENDPOINT" \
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
PROMOTING_REPO="apt"
for arch in amd64 arm64; do
  upload_obj "$APT_DIST/main/binary-$arch/Packages" "apt/dists/stable/main/binary-$arch/Packages" "public, max-age=60" "text/plain; charset=utf-8"
  upload_obj "$APT_DIST/main/binary-$arch/Packages.gz" "apt/dists/stable/main/binary-$arch/Packages.gz" "public, max-age=60" "application/gzip"
done
upload_obj "$APT_DIST/Release" "apt/dists/stable/Release" "public, max-age=60" "text/plain; charset=utf-8"
upload_obj "$APT_DIST/Release.gpg" "apt/dists/stable/Release.gpg" "public, max-age=60" "application/pgp-signature"
upload_obj "$APT_DIST/InRelease" "apt/dists/stable/InRelease" "public, max-age=60" "text/plain; charset=utf-8"
PROMOTING_REPO=""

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
PROMOTING_REPO="rpm"
upload_obj "$RPM_DIR/repodata/repomd.xml.asc" "rpm/stable/repodata/repomd.xml.asc" "public, max-age=60" "application/pgp-signature"
upload_obj "$RPM_DIR/repodata/repomd.xml" "rpm/stable/repodata/repomd.xml" "public, max-age=60" "application/xml"
PROMOTING_REPO=""

# 7. Best-effort prune (>7d stale metadata outside current+prev roots; packages beyond newest 10 & unindexed).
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
            for k in sorted(ks):
                if k not in keep: print(k)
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

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SCRIPT_PATH = resolve(import.meta.dirname, 'publish-linux-repos-r2.sh')

function hasCmd(name) {
  return spawnSync('sh', ['-c', `command -v ${name}`], { stdio: 'ignore' }).status === 0
}

function sha512Base64(buf) {
  return createHash('sha512').update(buf).digest('base64')
}

function makeTarSingleFile(filename, contentBuf) {
  const header = Buffer.alloc(512, 0)
  header.write(filename, 0, 'utf8')
  header.write('0000644\0', 100, 'ascii')
  header.write('0000000\0', 108, 'ascii')
  header.write('0000000\0', 116, 'ascii')
  header.write(`${contentBuf.length.toString(8).padStart(11, '0')}\0`, 124, 'ascii')
  header.write('00000000000\0', 136, 'ascii')
  header.write('        ', 148, 'ascii')
  header.write('0', 156, 'ascii')
  header.write('ustar\0', 257, 'ascii')
  header.write('00', 263, 'ascii')
  let sum = 0
  for (let i = 0; i < 512; i += 1) {
    sum += header[i]
  }
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  const padLen = (512 - (contentBuf.length % 512)) % 512
  return Buffer.concat([header, contentBuf, Buffer.alloc(padLen, 0), Buffer.alloc(1024, 0)])
}

function makeArArchive(members) {
  const chunks = [Buffer.from('!<arch>\n', 'ascii')]
  for (const { name, data } of members) {
    const hdr = `${name.padEnd(16, ' ')}${'0'.padEnd(12, ' ')}${'0'.padEnd(6, ' ')}${'0'.padEnd(6, ' ')}${'100644'.padEnd(8, ' ')}${String(data.length).padEnd(10, ' ')}\`\n`
    chunks.push(Buffer.from(hdr, 'ascii'), data)
    if (data.length % 2 === 1) {
      chunks.push(Buffer.from('\n', 'ascii'))
    }
  }
  return Buffer.concat(chunks)
}

function makeFakeDeb({ version, arch, useZst = false }) {
  const control = [
    'Package: orca-ide',
    `Version: ${version}`,
    `Architecture: ${arch}`,
    'Maintainer: Orca <support@orca.dev>',
    'Description: Orca IDE',
    ''
  ].join('\n')
  const controlTarGz = gzipSync(makeTarSingleFile('./control', Buffer.from(control, 'utf8')))
  const dataMemberName = useZst ? 'data.tar.zst' : 'data.tar.gz'
  const dataPayload = useZst
    ? Buffer.from('zstd-placeholder', 'utf8')
    : gzipSync(makeTarSingleFile('./usr/bin/orca-ide', Buffer.from('#!/bin/sh\n', 'utf8')))
  return makeArArchive([
    { name: 'debian-binary', data: Buffer.from('2.0\n', 'ascii') },
    { name: 'control.tar.gz', data: controlTarGz },
    { name: dataMemberName, data: dataPayload }
  ])
}

function writeReleaseFixtures(dir, version, { zstAmd64 = false, corruptSha = false } = {}) {
  mkdirSync(dir, { recursive: true })
  const debAmd64Name = `orca-ide_${version}_amd64.deb`
  const debArm64Name = `orca-ide_${version}_arm64.deb`
  const rpmX64Name = `orca-ide-${version}.x86_64.rpm`
  const rpmArm64Name = `orca-ide-${version}.aarch64.rpm`

  const debAmd64 = makeFakeDeb({ version, arch: 'amd64', useZst: zstAmd64 })
  const debArm64 = makeFakeDeb({ version, arch: 'arm64' })
  const rpmX64 = Buffer.from(`UNSIGNED-RPM-X64-${version}\n`, 'utf8')
  const rpmArm64 = Buffer.from(`UNSIGNED-RPM-ARM64-${version}\n`, 'utf8')

  writeFileSync(join(dir, debAmd64Name), debAmd64)
  writeFileSync(join(dir, debArm64Name), debArm64)
  writeFileSync(join(dir, rpmX64Name), rpmX64)
  writeFileSync(join(dir, rpmArm64Name), rpmArm64)

  const makeYaml = (debName, debBuf, rpmName, rpmBuf) =>
    [
      `version: ${version}`,
      'files:',
      `  - url: ${debName}`,
      `    sha512: ${corruptSha ? 'AAAA' : sha512Base64(debBuf)}`,
      `    size: ${debBuf.length}`,
      `  - url: ${rpmName}`,
      `    sha512: ${sha512Base64(rpmBuf)}`,
      `    size: ${rpmBuf.length}`,
      ''
    ].join('\n')

  writeFileSync(join(dir, 'latest-linux.yml'), makeYaml(debAmd64Name, debAmd64, rpmX64Name, rpmX64))
  writeFileSync(
    join(dir, 'latest-linux-arm64.yml'),
    makeYaml(debArm64Name, debArm64, rpmArm64Name, rpmArm64)
  )
}

function createTestGpgKey(baseDir, passphrase, expireDate = '2y') {
  const home = mkdtempSync(join(baseDir, 'gpg-gen-'))
  chmodSync(home, 0o700)
  const batch = [
    'Key-Type: RSA',
    'Key-Length: 2048',
    'Name-Real: Orca Test Release Key',
    'Name-Email: test-release@orca.dev',
    `Expire-Date: ${expireDate}`,
    passphrase ? `Passphrase: ${passphrase}` : '%no-protection',
    '%commit',
    ''
  ].join('\n')
  execFileSync('gpg', ['--batch', '--homedir', home, '--pinentry-mode', 'loopback', '--gen-key'], {
    input: batch,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const colons = execFileSync(
    'gpg',
    ['--batch', '--homedir', home, '--with-colons', '--list-secret-keys'],
    { encoding: 'utf8' }
  )
  let fpr = ''
  for (const line of colons.split('\n')) {
    const parts = line.split(':')
    if (parts[0] === 'fpr') {
      fpr = parts[9]
      break
    }
  }
  const privateKey = execFileSync(
    'gpg',
    [
      '--batch',
      '--yes',
      '--homedir',
      home,
      '--pinentry-mode',
      'loopback',
      '--passphrase-fd',
      '0',
      '--armor',
      '--export-secret-keys',
      fpr
    ],
    { input: passphrase, encoding: 'utf8' }
  )
  const publicKey = execFileSync(
    'gpg',
    ['--batch', '--homedir', home, '--armor', '--export', fpr],
    {
      encoding: 'utf8'
    }
  )
  spawnSync('gpgconf', ['--homedir', home, '--kill', 'gpg-agent'], { stdio: 'ignore' })
  return { fpr, privateKey, publicKey }
}

function createToolShims(binDir, stateDir) {
  mkdirSync(binDir, { recursive: true })
  mkdirSync(join(stateDir, 'r2'), { recursive: true })

  // Fake aws CLI: serves s3api list-objects-v2, s3 cp (up/down), s3 rm against stateDir/r2 and logs every call.
  const awsShim = `#!/usr/bin/env python3
import json, os, shutil, sys, datetime
state = ${JSON.stringify(stateDir)}
r2 = os.path.join(state, "r2")
log_path = os.path.join(state, "aws-calls.jsonl")
meta_path = os.path.join(state, "r2-mtime.json")
args = sys.argv[1:]
with open(log_path, "a", encoding="utf-8") as lf:
    lf.write(json.dumps({
        "args": args,
        "checksum": os.environ.get("AWS_REQUEST_CHECKSUM_CALCULATION", ""),
        "region": os.environ.get("AWS_DEFAULT_REGION", ""),
    }) + "\\n")

if args[:2] == ["s3api", "list-objects-v2"]:
    prefix = args[args.index("--prefix") + 1] if "--prefix" in args else ""
    mtimes = json.load(open(meta_path)) if os.path.exists(meta_path) else {}
    contents = []
    for root, _, files in os.walk(r2):
        for fn in files:
            full = os.path.join(root, fn)
            rel = os.path.relpath(full, r2).replace(os.sep, "/")
            if rel.startswith(prefix):
                ts = mtimes.get(rel, datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"))
                contents.append({"Key": rel, "Size": os.path.getsize(full), "LastModified": ts})
    print(json.dumps({"Contents": sorted(contents, key=lambda x: x["Key"])}))
    sys.exit(0)

if args[:2] == ["s3", "cp"]:
    src, dst = args[2], args[3]
    if dst.startswith("s3://"):
        key = dst.split("/", 3)[3]
        out = os.path.join(r2, key)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        shutil.copyfile(src, out)
    elif src.startswith("s3://"):
        key = src.split("/", 3)[3]
        inp = os.path.join(r2, key)
        if not os.path.exists(inp):
            sys.exit(f"NoSuchKey: {key}")
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copyfile(inp, dst)
    sys.exit(0)

if args[:2] == ["s3", "rm"]:
    key = args[2].split("/", 3)[3]
    target = os.path.join(r2, key)
    if os.path.exists(target):
        os.remove(target)
    sys.exit(0)

sys.exit(f"unsupported aws invocation: {args}")
`
  writeFileSync(join(binDir, 'aws'), awsShim, { mode: 0o755 })

  // Lightweight RPM tool shims so unit tests run on non-RPM hosts while asserting exact signing/repodata flags.
  const rpmsignShim = `#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == *"--addsign"* ]] || { echo "missing --addsign" >&2; exit 1; }
[[ "$*" == *"_gpg_digest_algo sha256"* ]] || { echo "missing sha256 digest macro" >&2; exit 1; }
[[ "$*" == *"--pinentry-mode loopback"* ]] || { echo "missing loopback pinentry" >&2; exit 1; }
target="\${!#}"
printf 'SIGNED-BY-TEST-RPMSIGN\\n' >> "$target"
`
  writeFileSync(join(binDir, 'rpmsign'), rpmsignShim, { mode: 0o755 })

  const rpmShim = `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--import"* ]]; then exit 0; fi
if [[ "$*" == *"--checksig"* ]]; then
  target="\${!#}"
  grep -q 'SIGNED-BY-TEST-RPMSIGN' "$target" || { echo "$target: digests SIGNATURES NOT OK"; exit 1; }
  echo "$target: digests signatures OK"
  exit 0
fi
exit 1
`
  writeFileSync(join(binDir, 'rpm'), rpmShim, { mode: 0o755 })

  const createrepoShim = `#!/usr/bin/env python3
import gzip, hashlib, os, sys
args = sys.argv[1:]
for req in ("--unique-md-filenames", "--general-compress-type=gz", "--no-database"):
    if req not in args:
        sys.exit(f"missing required createrepo_c flag: {req}")
repo_dir = args[-1]
pkgs = sorted(os.listdir(os.path.join(repo_dir, "packages")))
repodata = os.path.join(repo_dir, "repodata")
os.makedirs(repodata, exist_ok=True)
primary = gzip.compress(("\\n".join(pkgs) + "\\n").encode("utf-8"), mtime=0)
digest = hashlib.sha256(primary).hexdigest()
primary_name = f"{digest}-primary.xml.gz"
open(os.path.join(repodata, primary_name), "wb").write(primary)
repomd = f"<repomd><data type=\\"primary\\"><location href=\\"repodata/{primary_name}\\"/></data></repomd>\\n"
open(os.path.join(repodata, "repomd.xml"), "w", encoding="utf-8").write(repomd)
`
  writeFileSync(join(binDir, 'createrepo_c'), createrepoShim, { mode: 0o755 })
}

function makeAptStanza(version, arch) {
  return [
    'Package: orca-ide',
    `Version: ${version}`,
    `Architecture: ${arch}`,
    'Maintainer: Orca <support@orca.dev>',
    'Description: Orca IDE',
    `Filename: pool/main/o/orca-ide/orca-ide_${version}_${arch}.deb`,
    'Size: 123',
    'SHA256: deadbeef'
  ].join('\n')
}

function parseAwsCalls(stateDir) {
  const p = join(stateDir, 'aws-calls.jsonl')
  if (!existsSync(p)) {
    return []
  }
  return readFileSync(p, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

describe.skipIf(!hasCmd('gpg') || !hasCmd('ar') || !hasCmd('python3'))(
  'publish-linux-repos-r2.sh',
  () => {
    let tempRoot
    let testKey
    const passphrase = 'test-passphrase-1234'

    beforeAll(() => {
      tempRoot = mkdtempSync(join(tmpdir(), 'orca-linux-repos-test-'))
      testKey = createTestGpgKey(tempRoot, passphrase)
    })

    afterAll(() => {
      if (tempRoot) {
        rmSync(tempRoot, { recursive: true, force: true })
      }
    })

    function runScript(args, { env = {}, binDir } = {}) {
      const pathVal = binDir ? `${binDir}:${process.env.PATH}` : process.env.PATH
      return spawnSync(SCRIPT_PATH, args, {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: pathVal,
          LINUX_REPO_GPG_PRIVATE_KEY: testKey.privateKey,
          LINUX_REPO_GPG_PASSPHRASE: passphrase,
          KEYRING_ASC_PATH: join(tempRoot, 'nonexistent-keyring.asc'),
          ...env
        }
      })
    }

    it('validates strict stable semver tags and rejects prereleases and non-desktop tags', () => {
      for (const badTag of [
        'v1.4.324-rc.1',
        'v1.4.324-beta.0',
        'android-v0.0.80',
        'hourly-20261227',
        '1.4.324',
        'v01.4.324',
        'not-a-tag'
      ]) {
        const res = runScript(['--tag', badTag, '--dry-run'])
        expect(res.status, `expected ${badTag} to fail`).not.toBe(0)
        expect(res.stderr).toContain('refusing non-stable tag')
      }
    })

    it('rejects .deb archives containing .zst members and tampered SHA-512 manifests', () => {
      const zstDir = join(tempRoot, 'fixtures-zst')
      writeReleaseFixtures(zstDir, '1.4.324', { zstAmd64: true })
      const zstRes = runScript([
        '--tag',
        'v1.4.324',
        '--dry-run',
        '--local-dir',
        zstDir,
        '--work-dir',
        join(tempRoot, 'work-zst')
      ])
      expect(zstRes.status).not.toBe(0)
      expect(zstRes.stderr).toContain('zstd member')

      const badShaDir = join(tempRoot, 'fixtures-bad-sha')
      writeReleaseFixtures(badShaDir, '1.4.324', { corruptSha: true })
      const shaRes = runScript([
        '--tag',
        'v1.4.324',
        '--dry-run',
        '--local-dir',
        badShaDir,
        '--work-dir',
        join(tempRoot, 'work-sha')
      ])
      expect(shaRes.status).not.toBe(0)
      expect(shaRes.stderr).toContain('sha512 mismatch')
    })

    it('merges APT stanzas (retaining newest 5), signs with real GPG VALIDSIG, uploads bottom-up, and prunes stale objects', () => {
      const caseDir = join(tempRoot, 'case-e2e')
      const localDir = join(caseDir, 'local')
      const stateDir = join(caseDir, 'state')
      const binDir = join(caseDir, 'bin')
      const workDir = join(caseDir, 'work')
      writeReleaseFixtures(localDir, '1.4.324')
      createToolShims(binDir, stateDir)

      const origRpmX64 = readFileSync(join(localDir, 'orca-ide-1.4.324.x86_64.rpm'))
      const r2 = join(stateDir, 'r2')

      // Seed 5 prior APT versions (1.4.319..1.4.323) so publishing 1.4.324 must keep 320..324 and drop 319.
      for (const arch of ['amd64', 'arm64']) {
        const pkgDir = join(r2, 'apt/dists/stable/main', `binary-${arch}`)
        mkdirSync(pkgDir, { recursive: true })
        const seeded = ['1.4.323', '1.4.322', '1.4.321', '1.4.320', '1.4.319']
          .map((v) => makeAptStanza(v, arch))
          .join('\n\n')
        writeFileSync(join(pkgDir, 'Packages'), `${seeded}\n`)
      }

      // Seed 11 prior pool .debs and 11 prior RPMs + stale >7d by-hash & repodata to verify retention + pruning.
      const mtimes = {}
      const oldTs = '2026-01-01T00:00:00Z'
      const recentTs = new Date().toISOString()
      mkdirSync(join(r2, 'apt/pool/main/o/orca-ide'), { recursive: true })
      mkdirSync(join(r2, 'rpm/stable/packages'), { recursive: true })
      for (let minor = 313; minor <= 323; minor += 1) {
        const v = `1.4.${minor}`
        writeFileSync(join(r2, `apt/pool/main/o/orca-ide/orca-ide_${v}_amd64.deb`), `old-deb-${v}`)
        writeFileSync(join(r2, `rpm/stable/packages/orca-ide-${v}.x86_64.rpm`), `old-rpm-${v}`)
        writeFileSync(join(r2, `rpm/stable/packages/orca-ide-${v}.aarch64.rpm`), `old-rpm-arm-${v}`)
      }
      const oldByHashKey = 'apt/dists/stable/main/binary-amd64/by-hash/SHA256/0000stale'
      const freshByHashKey = 'apt/dists/stable/main/binary-amd64/by-hash/SHA256/1111fresh'
      mkdirSync(join(r2, 'apt/dists/stable/main/binary-amd64/by-hash/SHA256'), { recursive: true })
      writeFileSync(join(r2, oldByHashKey), 'stale')
      writeFileSync(join(r2, freshByHashKey), 'fresh')
      mtimes[oldByHashKey] = oldTs
      mtimes[freshByHashKey] = recentTs

      const oldRepodataKey = 'rpm/stable/repodata/0000stale-primary.xml.gz'
      mkdirSync(join(r2, 'rpm/stable/repodata'), { recursive: true })
      writeFileSync(join(r2, oldRepodataKey), 'stale-repodata')
      mtimes[oldRepodataKey] = oldTs
      writeFileSync(join(stateDir, 'r2-mtime.json'), JSON.stringify(mtimes))

      // Matching committed keyring must pass.
      const keyringPath = join(caseDir, 'committed-keyring.asc')
      writeFileSync(keyringPath, testKey.publicKey)

      const res = runScript(['--tag', 'v1.4.324', '--local-dir', localDir, '--work-dir', workDir], {
        binDir,
        env: {
          R2_ACCESS_KEY_ID: 'test-key-id',
          R2_SECRET_ACCESS_KEY: 'test-secret',
          KEYRING_ASC_PATH: keyringPath
        }
      })
      expect(res.status, res.stderr).toBe(0)

      // Source local RPM must remain completely untouched.
      expect(readFileSync(join(localDir, 'orca-ide-1.4.324.x86_64.rpm'))).toEqual(origRpmX64)

      // APT Packages retains newest 5 versions (1.4.324 down to 1.4.320), drops 1.4.319.
      const amd64Packages = readFileSync(
        join(r2, 'apt/dists/stable/main/binary-amd64/Packages'),
        'utf8'
      )
      const versions = [...amd64Packages.matchAll(/^Version: (.+)$/gm)].map((m) => m[1])
      expect(versions).toEqual(['1.4.324', '1.4.323', '1.4.322', '1.4.321', '1.4.320'])
      expect(
        gunzipSync(
          readFileSync(join(r2, 'apt/dists/stable/main/binary-amd64/Packages.gz'))
        ).toString('utf8')
      ).toBe(amd64Packages)

      // Release headers & by-hash integrity.
      const releaseText = readFileSync(join(r2, 'apt/dists/stable/Release'), 'utf8')
      expect(releaseText).toContain('Origin: Orca\n')
      expect(releaseText).toContain('Suite: stable\n')
      expect(releaseText).toContain('Architectures: amd64 arm64\n')
      expect(releaseText).toContain('Acquire-By-Hash: yes\n')
      const pkgSha256 = createHash('sha256').update(amd64Packages).digest('hex')
      const pkgSha512 = createHash('sha512').update(amd64Packages).digest('hex')
      expect(
        readFileSync(
          join(r2, `apt/dists/stable/main/binary-amd64/by-hash/SHA256/${pkgSha256}`),
          'utf8'
        )
      ).toBe(amd64Packages)
      expect(
        readFileSync(
          join(r2, `apt/dists/stable/main/binary-amd64/by-hash/SHA512/${pkgSha512}`),
          'utf8'
        )
      ).toBe(amd64Packages)

      // Independently verify real GPG signatures (InRelease, Release.gpg, repomd.xml.asc) using published keyring.
      const verifyHome = mkdtempSync(join(tempRoot, 'gpg-verify-'))
      chmodSync(verifyHome, 0o700)
      execFileSync(
        'gpg',
        ['--batch', '--homedir', verifyHome, '--import', join(r2, 'keys/orca-archive-keyring.gpg')],
        { stdio: 'pipe' }
      )
      const checkValidsig = (args) => {
        const out = execFileSync(
          'gpg',
          ['--batch', '--homedir', verifyHome, '--status-fd', '1', '--verify', ...args],
          { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
        )
        expect(out).toContain(`[GNUPG:] VALIDSIG ${testKey.fpr}`)
      }
      checkValidsig([join(r2, 'apt/dists/stable/InRelease')])
      checkValidsig([
        join(r2, 'apt/dists/stable/Release.gpg'),
        join(r2, 'apt/dists/stable/Release')
      ])
      checkValidsig([
        join(r2, 'rpm/stable/repodata/repomd.xml.asc'),
        join(r2, 'rpm/stable/repodata/repomd.xml')
      ])
      spawnSync('gpgconf', ['--homedir', verifyHome, '--kill', 'gpg-agent'], { stdio: 'ignore' })

      // RPM primary metadata indexed newest 5 releases (1.4.320..1.4.324, 2 arches each = 10 RPMs).
      const repomdXml = readFileSync(join(r2, 'rpm/stable/repodata/repomd.xml'), 'utf8')
      const primaryMatch = repomdXml.match(/href="(repodata\/[^"]+)"/)
      expect(primaryMatch).not.toBeNull()
      const indexedRpms = gunzipSync(readFileSync(join(r2, 'rpm/stable', primaryMatch[1])))
        .toString('utf8')
        .trim()
        .split('\n')
      expect(indexedRpms).toContain('orca-ide-1.4.324.x86_64.rpm')
      expect(indexedRpms).toContain('orca-ide-1.4.320.x86_64.rpm')
      expect(indexedRpms).not.toContain('orca-ide-1.4.319.x86_64.rpm')

      // Assert strict bottom-up upload ordering, cache-control headers, and R2 checksum env var.
      const calls = parseAwsCalls(stateDir)
      const uploads = calls
        .filter((c) => c.args[0] === 's3' && c.args[1] === 'cp' && c.args[3].startsWith('s3://'))
        .map((c) => ({
          key: c.args[3].split('/').slice(3).join('/'),
          cache: c.args[c.args.indexOf('--cache-control') + 1],
          checksum: c.checksum
        }))
      expect(uploads.every((u) => u.checksum === 'when_required')).toBe(true)

      const keyIdx = (k) => uploads.findIndex((u) => u.key === k)
      const aptUploads = uploads.filter((u) => u.key.startsWith('apt/'))
      const rpmUploads = uploads.filter((u) => u.key.startsWith('rpm/'))

      expect(uploads[0].key).toBe('keys/orca-archive-keyring.asc')
      expect(uploads[0].cache).toBe('public, max-age=3600')
      expect(uploads[1].key).toBe('keys/orca-archive-keyring.gpg')
      expect(uploads[1].cache).toBe('public, max-age=3600')

      // APT: pool + by-hash (immutable) before Packages/Release/Release.gpg (max-age=60), InRelease LAST.
      expect(aptUploads.at(-1).key).toBe('apt/dists/stable/InRelease')
      expect(aptUploads.at(-1).cache).toBe('public, max-age=60')
      const firstAptMutableIdx = uploads.findIndex(
        (u) => u.key.startsWith('apt/') && !u.cache.includes('immutable')
      )
      const lastAptImmutableIdx = uploads.findLastIndex(
        (u) => u.key.startsWith('apt/') && u.cache.includes('immutable')
      )
      expect(lastAptImmutableIdx).toBeLessThan(firstAptMutableIdx)
      expect(keyIdx('apt/dists/stable/Release.gpg')).toBeLessThan(
        keyIdx('apt/dists/stable/InRelease')
      )

      // RPM: packages + hashed repodata (immutable) before repomd.xml.asc, repomd.xml LAST.
      expect(rpmUploads.at(-1).key).toBe('rpm/stable/repodata/repomd.xml')
      expect(rpmUploads.at(-1).cache).toBe('public, max-age=60')
      expect(keyIdx('rpm/stable/repodata/repomd.xml.asc')).toBeLessThan(
        keyIdx('rpm/stable/repodata/repomd.xml')
      )
      const lastRpmImmutableIdx = uploads.findLastIndex(
        (u) => u.key.startsWith('rpm/') && u.cache.includes('immutable')
      )
      expect(lastRpmImmutableIdx).toBeLessThan(keyIdx('rpm/stable/repodata/repomd.xml.asc'))

      // Pruning removed >7d stale blobs and versions beyond newest 10 (1.4.313, 1.4.314), never used s3 sync --delete.
      expect(calls.some((c) => c.args.includes('sync') || c.args.includes('--delete'))).toBe(false)
      expect(existsSync(join(r2, oldByHashKey))).toBe(false)
      expect(existsSync(join(r2, freshByHashKey))).toBe(true)
      expect(existsSync(join(r2, oldRepodataKey))).toBe(false)
      expect(existsSync(join(r2, 'apt/pool/main/o/orca-ide/orca-ide_1.4.313_amd64.deb'))).toBe(
        false
      )
      expect(existsSync(join(r2, 'apt/pool/main/o/orca-ide/orca-ide_1.4.315_amd64.deb'))).toBe(true)
      expect(existsSync(join(r2, 'rpm/stable/packages/orca-ide-1.4.313.x86_64.rpm'))).toBe(false)
      expect(existsSync(join(r2, 'rpm/stable/packages/orca-ide-1.4.315.x86_64.rpm'))).toBe(true)

      // Non-regression guard: retrying older tag v1.4.322 against live 1.4.324 must fail closed with zero uploads.
      const callsBefore = parseAwsCalls(stateDir).length
      const olderDir = join(caseDir, 'local-older')
      writeReleaseFixtures(olderDir, '1.4.322')
      const regRes = runScript(
        ['--tag', 'v1.4.322', '--local-dir', olderDir, '--work-dir', join(caseDir, 'work-older')],
        {
          binDir,
          env: {
            R2_ACCESS_KEY_ID: 'test-key-id',
            R2_SECRET_ACCESS_KEY: 'test-secret',
            KEYRING_ASC_PATH: keyringPath
          }
        }
      )
      expect(regRes.status).not.toBe(0)
      expect(regRes.stderr).toContain('refusing to regress live APT')
      const uploadsAfter = parseAwsCalls(stateDir)
        .slice(callsBefore)
        .filter((c) => c.args[0] === 's3' && c.args[1] === 'cp' && c.args[3].startsWith('s3://'))
      expect(uploadsAfter).toEqual([])
    })

    it('rejects a committed keyring mismatch, warns on <90d key expiry, and supports offline --dry-run', () => {
      const caseDir = join(tempRoot, 'case-keyring-dryrun')
      const localDir = join(caseDir, 'local')
      const stateDir = join(caseDir, 'state')
      const binDir = join(caseDir, 'bin')
      writeReleaseFixtures(localDir, '1.4.325')
      createToolShims(binDir, stateDir)

      const expiringKey = createTestGpgKey(tempRoot, '', '30d')
      const wrongKeyring = join(caseDir, 'wrong-keyring.asc')
      writeFileSync(wrongKeyring, expiringKey.publicKey)

      const mismatchRes = runScript(
        [
          '--tag',
          'v1.4.325',
          '--dry-run',
          '--local-dir',
          localDir,
          '--work-dir',
          join(caseDir, 'w1')
        ],
        {
          binDir,
          env: {
            R2_ACCESS_KEY_ID: '',
            R2_SECRET_ACCESS_KEY: '',
            KEYRING_ASC_PATH: wrongKeyring
          }
        }
      )
      expect(mismatchRes.status).not.toBe(0)
      expect(mismatchRes.stderr).toContain('does not match committed keyring')

      const dryRes = runScript(
        [
          '--tag',
          'v1.4.325',
          '--dry-run',
          '--local-dir',
          localDir,
          '--work-dir',
          join(caseDir, 'w2')
        ],
        {
          binDir,
          env: {
            R2_ACCESS_KEY_ID: '',
            R2_SECRET_ACCESS_KEY: '',
            LINUX_REPO_GPG_PRIVATE_KEY: expiringKey.privateKey,
            LINUX_REPO_GPG_PASSPHRASE: ''
          }
        }
      )
      expect(dryRes.status, dryRes.stderr).toBe(0)
      expect(dryRes.stderr).toContain('WARNING: signing key')
      expect(dryRes.stderr).toContain('expires in')
      expect(dryRes.stderr).toContain('[dry-run] upload apt/dists/stable/InRelease')
      expect(dryRes.stderr).toContain('[dry-run] upload rpm/stable/repodata/repomd.xml')
      expect(parseAwsCalls(stateDir)).toEqual([])
    })
  }
)

import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SCRIPT_PATH = resolve(import.meta.dirname, 'publish-linux-repos-r2.sh')
const R2_ENV = {
  R2_ACCESS_KEY_ID: 'k',
  R2_SECRET_ACCESS_KEY: 's',
  RETRY_DELAY: '0',
  RETRY_ATTEMPTS_S3: '1'
}

const hasCmd = (n) => spawnSync('sh', ['-c', `command -v ${n}`], { stdio: 'ignore' }).status === 0
const sha = (alg, buf, enc = 'hex') => createHash(alg).update(buf).digest(enc)
const gpg = (home, args, input) =>
  execFileSync('gpg', ['--batch', '--yes', '--homedir', home, ...args], {
    input,
    encoding: 'utf8',
    stdio: 'pipe'
  })

const GPG_BASE = '--pinentry-mode loopback --passphrase-fd 0'.split(' ')
const gpgSignFile = (key, mode, src, dst) => {
  const head = [...GPG_BASE, '--digest-algo', 'SHA256', '--local-user', key.fpr]
  gpg(key.home, [...head, ...mode, '--output', dst, src], key.passphrase)
}

function makeTar(filename, buf) {
  const h = Buffer.alloc(512, 0)
  h.write(filename, 0, 'utf8')
  h.write('0000644\x000000000\x000000000\x00', 100, 'ascii')
  h.write(`${buf.length.toString(8).padStart(11, '0')}\x0000000000000\x00        0`, 124, 'ascii')
  h.write('ustar\x0000', 257, 'ascii')
  let sum = 0
  for (let i = 0; i < 512; i += 1) {
    sum += h[i]
  }
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  const pad = Buffer.alloc((512 - (buf.length % 512)) % 512, 0)
  return Buffer.concat([h, buf, pad, Buffer.alloc(1024, 0)])
}

function makeFakeDeb({ version, arch, pkg = 'orca-ide', useZst = false, extra = '' }) {
  const ctrl = `Package: ${pkg}\nVersion: ${version}\nArchitecture: ${arch}\nMaintainer: Orca <support@orca.dev>\nDescription: Orca IDE\n`
  const data = useZst
    ? Buffer.from('zstd-placeholder')
    : gzipSync(makeTar('./usr/bin/orca-ide', Buffer.from(`#!/bin/sh\n${extra}\n`)))
  const members = [
    ['debian-binary', Buffer.from('2.0\n')],
    ['control.tar.gz', gzipSync(makeTar('./control', Buffer.from(ctrl)))],
    [useZst ? 'data.tar.zst' : 'data.tar.gz', data]
  ]
  const chunks = [Buffer.from('!<arch>\n')]
  for (const [name, buf] of members) {
    const hdr = `${name.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(buf.length).padEnd(10)}\`\n`
    chunks.push(Buffer.from(hdr), buf, ...(buf.length % 2 ? [Buffer.from('\n')] : []))
  }
  return Buffer.concat(chunks)
}

const makeFakeRpm = ({ version, arch, name = 'orca-ide', size = 4096, extra = '' }) =>
  Buffer.from(
    `NAME:${name}\nVERSION:${version}\nARCH:${arch}\nSIZE:${size}\nPAYLOAD:${extra || version}\n`
  )

function signRpmWithKey(rpmBuf, key, tmpDir) {
  const p = join(tmpDir, `rpm-${Math.random().toString(36).slice(2)}`)
  fs.writeFileSync(p, rpmBuf)
  gpgSignFile(key, ['--detach-sign', '--armor'], p, `${p}.asc`)
  const out = Buffer.concat([rpmBuf, Buffer.from('\n---RPMSIG---\n'), fs.readFileSync(`${p}.asc`)])
  fs.rmSync(p, { force: true })
  fs.rmSync(`${p}.asc`, { force: true })
  return out
}

function writeReleaseFixtures(dir, v, o = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const d64 = makeFakeDeb({
    version: v,
    arch: 'amd64',
    pkg: o.debPkg,
    useZst: o.zstAmd64,
    extra: o.extra
  })
  const r64 = makeFakeRpm({
    version: v,
    arch: 'x86_64',
    name: o.rpmName,
    size: o.rpmSize,
    extra: o.rpmExtra ?? o.extra
  })
  const names = [
    [`orca-ide_${v}_amd64.deb`, d64],
    [`orca-ide_${v}_arm64.deb`, makeFakeDeb({ version: v, arch: 'arm64', extra: o.extra })],
    [`orca-ide-${v}.x86_64.rpm`, r64],
    [`orca-ide-${v}.aarch64.rpm`, makeFakeRpm({ version: v, arch: 'aarch64', extra: o.extra })]
  ]
  names.forEach(([n, b]) => fs.writeFileSync(join(dir, n), b))
  const yml = ([dn, db], [rn, rb], x64) => {
    const hdr =
      x64 && o.unclosedQuote
        ? `version: "${v}\n`
        : x64 && o.quotedDupKey
          ? `"version": 1.4.326\nversion: ${v}\n`
          : `version: ${v}\n${x64 && o.dupKey ? `version: ${v}\n` : ''}`
    const debSha = x64 && o.corruptSha ? 'AAAA' : sha('sha512', db, 'base64')
    const debSz = x64 && o.wrongSize ? db.length + 1 : db.length
    return `${hdr}files:\n  - url: ${dn}\n    sha512: ${debSha}\n    size: ${debSz}\n  - url: ${rn}\n    sha512: ${sha('sha512', rb, 'base64')}\n    size: ${rb.length}\n`
  }
  fs.writeFileSync(join(dir, 'latest-linux.yml'), yml(names[0], names[2], true))
  fs.writeFileSync(join(dir, 'latest-linux-arm64.yml'), yml(names[1], names[3], false))
}

function createTestGpgKey(baseDir, passphrase, expireDate = '2y') {
  const home = fs.mkdtempSync(join(baseDir, 'gpg-gen-'))
  fs.chmodSync(home, 0o700)
  const batch = `Key-Type: RSA\nKey-Length: 2048\nKey-Usage: cert\nSubkey-Type: RSA\nSubkey-Length: 2048\nSubkey-Usage: sign\nName-Real: Orca Test Key\nName-Email: test@orca.dev\nExpire-Date: ${expireDate}\n${passphrase ? `Passphrase: ${passphrase}` : '%no-protection'}\n%commit\n`
  gpg(home, ['--pinentry-mode', 'loopback', '--gen-key'], batch)
  const fpr = gpg(home, ['--with-colons', '--list-secret-keys'])
    .split('\n')
    .find((l) => l.startsWith('fpr:'))
    .split(':')[9]
  const privateKey = gpg(home, [...GPG_BASE, '--armor', '--export-secret-subkeys', fpr], passphrase)
  const [ascPath, gpgPath] = ['orca-archive-keyring.asc', 'orca-archive-keyring.gpg'].map((f) =>
    join(home, f)
  )
  fs.writeFileSync(ascPath, gpg(home, ['--armor', '--export', fpr]))
  fs.writeFileSync(gpgPath, execFileSync('gpg', ['--batch', '--homedir', home, '--export', fpr]))
  return { home, fpr, passphrase, privateKey, ascPath, gpgPath }
}

function createToolShims(binDir, stateDir) {
  fs.mkdirSync(binDir, { recursive: true })
  fs.mkdirSync(join(stateDir, 'r2'), { recursive: true })
  const put = (n, s) =>
    fs.writeFileSync(join(binDir, n), `#!/usr/bin/env python3\n${s}`, { mode: 0o755 })
  put(
    'aws',
    `import datetime,json,os,shutil,sys
st=${JSON.stringify(stateDir)};r2,lp,mp,a=os.path.join(st,"r2"),os.path.join(st,"aws-calls.jsonl"),os.path.join(st,"r2-mtime.json"),sys.argv[1:]
open(lp,"a").write(json.dumps({"args":a,"checksum":os.environ.get("AWS_REQUEST_CHECKSUM_CALCULATION","")})+"\\n")
if a[:2]==["s3api","list-objects-v2"]:
 pfx=a[a.index("--prefix")+1] if "--prefix" in a else "";mt=json.load(open(mp)) if os.path.exists(mp) else {}
 now=datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00","Z")
 out=[{"Key":rel,"Size":os.path.getsize(os.path.join(r,f)),"LastModified":mt.get(rel,now)} for r,_,fs in os.walk(r2) for f in fs for rel in [os.path.relpath(os.path.join(r,f),r2).replace(os.sep,"/")] if rel.startswith(pfx)]
 print(json.dumps({"Contents":sorted(out,key=lambda x:x["Key"])}));sys.exit(0)
if a[:2]==["s3","cp"]:
 src,dst=a[2],a[3]
 if dst.startswith("s3://"):
  k=dst.split("/",3)[3];p=os.path.join(r2,k)
  if os.environ.get("AWS_FAIL_ON_STAGE_UPLOAD_KEY","")==k and "/stage/" in src: sys.exit(f"fail {k}")
  os.makedirs(os.path.dirname(p),exist_ok=True);shutil.copyfile(src,p)
 else:
  k=src.split("/",3)[3];p=os.path.join(r2,k)
  if not os.path.exists(p): sys.exit(f"NoSuchKey: {k}")
  os.makedirs(os.path.dirname(dst),exist_ok=True);shutil.copyfile(p,dst)
 sys.exit(0)
if a[:2]==["s3","rm"]:
 p=os.path.join(r2,a[2].split("/",3)[3]);os.path.exists(p) and os.remove(p);sys.exit(0)
sys.exit(f"bad aws: {a}")\n`
  )
  if (!hasCmd('dpkg-scanpackages')) {
    put(
      'dpkg-scanpackages',
      `import gzip,hashlib,io,os,sys,tarfile
res=[]
for r,_,fs in os.walk([x for x in sys.argv[1:] if not x.startswith('-')][0]):
 for fn in sorted(fs):
  if not fn.endswith('.deb'): continue
  rel=os.path.join(r,fn);raw=open(rel,'rb').read();pos,ctrl=8,None
  while pos+60<=len(raw):
   nm=raw[pos:pos+16].decode('ascii','replace').strip().rstrip('/');sz=int(raw[pos+48:pos+58].decode('ascii','replace').strip());pos+=60;d=raw[pos:pos+sz];pos+=sz+(sz%2)
   if nm=='control.tar.gz': ctrl=gzip.decompress(d);break
  with tarfile.open(fileobj=io.BytesIO(ctrl),mode='r:') as tf:
   ct=next(tf.extractfile(m).read().decode() for m in tf.getmembers() if m.name.lstrip('./')=='control').rstrip()
  res.append("\\n".join([ct,f"Filename: {rel}",f"Size: {len(raw)}",f"MD5sum: {hashlib.md5(raw).hexdigest()}",f"SHA1: {hashlib.sha1(raw).hexdigest()}",f"SHA256: {hashlib.sha256(raw).hexdigest()}",f"SHA512: {hashlib.sha512(raw).hexdigest()}"]))
print("\\n\\n".join(res)+"\\n")\n`
    )
  }
  put(
    'rpmsign',
    `import os,subprocess,sys,time
a=sys.argv[1:];j=" ".join(a)
for r in ("--addsign","_gpg_digest_algo sha256","--pinentry-mode loopback"):
 if r not in j: sys.exit(f"missing {r}")
kid,t=a[a.index("--key-id")+1],a[-1]
ex=next((a[i+1].split(" ",1)[1] for i,x in enumerate(a[:-1]) if x=="--define" and a[i+1].startswith("_gpg_sign_cmd_extra_args ")),"")
pa=["--passphrase-file",ex.split("--passphrase-file",1)[1].strip().split()[0]] if "--passphrase-file" in ex else []
raw=open(t,"rb").read().split(b"\\n---RPMSIG---\\n",1)[0];open(t,"wb").write(raw);sp=t+".sig"
subprocess.run(["gpg","--batch","--yes","--homedir",os.environ["GNUPGHOME"],"--pinentry-mode","loopback",*pa,"--digest-algo","SHA256","--local-user",kid,"--comment",f"ts={time.time_ns()}","--detach-sign","--armor","--output",sp,t],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
open(t,"wb").write(raw+b"\\n---RPMSIG---\\n"+open(sp,"rb").read());os.remove(sp)\n`
  )
  put(
    'rpm',
    `import hashlib,os,subprocess,sys,tempfile
a=sys.argv[1:];gd=os.path.join(a[a.index("--dbpath")+1],"gpg");os.makedirs(gd,mode=0o700,exist_ok=True)
if "--import" in a:
 subprocess.run(["gpg","--batch","--homedir",gd,"--import",a[-1]],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);sys.exit(0)
if "-qp" in a:
 qf=a[a.index("--qf")+1];lines=open(a[-1],"rb").read().split(b"\\n---RPMSIG---\\n",1)[0].decode("utf-8","replace").splitlines()
 kv=dict(l.split(":",1) for l in lines if ":" in l)
 kv["SHA256HEADER"]=hashlib.sha256("\\n".join(l for l in lines if not l.startswith("PAYLOAD:")).encode()).hexdigest()
 kv["PAYLOADDIGEST"]=hashlib.sha256(kv.get("PAYLOAD","").encode()).hexdigest()
 for k in ("NAME","VERSION","ARCH","SIZE","SHA256HEADER","PAYLOADDIGEST"): qf=qf.replace(f"%{{{k}}}",kv.get(k,""))
 sys.stdout.write(qf.encode().decode("unicode_escape"));sys.exit(0)
if "--checksig" in a:
 ps=open(a[-1],"rb").read().split(b"\\n---RPMSIG---\\n",1)
 if "--nosignature" in a:
  ok=b"NAME:" in ps[0] and b"PAYLOAD:" in ps[0];print(f"{a[-1]}: {'digests OK' if ok else 'DIGESTS NOT OK'}");sys.exit(0 if ok else 1)
 if len(ps)!=2: print(f"{a[-1]}: digests SIGNATURES NOT OK");sys.exit(1)
 with tempfile.NamedTemporaryFile(delete=False) as df,tempfile.NamedTemporaryFile(delete=False) as sf:
  df.write(ps[0]);sf.write(ps[1]);dp,sp=df.name,sf.name
 try: rc=subprocess.run(["gpg","--batch","--homedir",gd,"--verify",sp,dp],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode
 finally: os.remove(dp);os.remove(sp)
 print(f"{a[-1]}: digests {'signatures OK' if rc==0 else 'SIGNATURES NOT OK'}");sys.exit(rc)
sys.exit(1)\n`
  )
  put(
    'createrepo_c',
    `import gzip,hashlib,os,sys
for r in ("--unique-md-filenames","--general-compress-type=gz","--no-database"):
 if r not in sys.argv[1:]: sys.exit(f"missing {r}")
rd=os.path.join(sys.argv[-1],"repodata");os.makedirs(rd,exist_ok=True)
p=gzip.compress(("\\n".join(sorted(os.listdir(os.path.join(sys.argv[-1],"packages"))))+"\\n").encode(),mtime=0)
pn=f"{hashlib.sha256(p).hexdigest()}-primary.xml.gz";open(os.path.join(rd,pn),"wb").write(p)
open(os.path.join(rd,"repomd.xml"),"w").write(f'<repomd><data type="primary"><location href="repodata/{pn}"/></data></repomd>\\n')\n`
  )
}

function seedSignedAptRepo(r2, versions, key) {
  const s256 = []
  const s512 = []
  const bhKeys = []
  for (const arch of ['amd64', 'arm64']) {
    const dir = join(r2, 'apt/dists/stable/main', `binary-${arch}`)
    fs.mkdirSync(dir, { recursive: true })
    const stanzas = versions.map(
      (v) =>
        `Package: orca-ide\nVersion: ${v}\nArchitecture: ${arch}\nMaintainer: Orca <support@orca.dev>\nDescription: Orca IDE\nFilename: pool/main/o/orca-ide/orca-ide_${v}_${arch}.deb\nSize: 123\nSHA256: deadbeef`
    )
    const buf = Buffer.from(`${stanzas.join('\n\n')}\n`)
    const gz = gzipSync(buf, { mtime: 0 })
    for (const { fn, data } of [
      { fn: 'Packages', data: buf },
      { fn: 'Packages.gz', data: gz }
    ]) {
      fs.writeFileSync(join(dir, fn), data)
      for (const { alg, rows } of [
        { alg: 'SHA256', rows: s256 },
        { alg: 'SHA512', rows: s512 }
      ]) {
        const dig = sha(alg.toLowerCase(), data)
        rows.push(` ${dig} ${String(data.length).padStart(16)} main/binary-${arch}/${fn}`)
        fs.mkdirSync(join(dir, 'by-hash', alg), { recursive: true })
        fs.writeFileSync(join(dir, 'by-hash', alg, dig), data)
        bhKeys.push(`apt/dists/stable/main/binary-${arch}/by-hash/${alg}/${dig}`)
      }
    }
  }
  const rel = join(r2, 'apt/dists/stable/Release')
  fs.writeFileSync(
    rel,
    `Origin: Orca\nSuite: stable\nAcquire-By-Hash: yes\nSHA256:\n${s256.join('\n')}\nSHA512:\n${s512.join('\n')}\n`
  )
  gpgSignFile(key, ['--clearsign'], rel, join(r2, 'apt/dists/stable/InRelease'))
  gpgSignFile(key, ['--detach-sign', '--armor'], rel, join(r2, 'apt/dists/stable/Release.gpg'))
  return bhKeys
}

function seedSignedRpmRoot(r2, key, primaryName = 'aaaa1111-primary.xml.gz') {
  const rd = join(r2, 'rpm/stable/repodata')
  fs.mkdirSync(rd, { recursive: true })
  fs.writeFileSync(join(rd, primaryName), gzipSync(Buffer.from('prev-primary\n')))
  const repomd = join(rd, 'repomd.xml')
  fs.writeFileSync(
    repomd,
    `<repomd><data type="primary"><location href="repodata/${primaryName}"/></data></repomd>\n`
  )
  gpgSignFile(key, ['--detach-sign', '--armor'], repomd, join(rd, 'repomd.xml.asc'))
  return `rpm/stable/repodata/${primaryName}`
}

function awsUploads(stateDir) {
  const p = join(stateDir, 'aws-calls.jsonl')
  if (!fs.existsSync(p)) {
    return []
  }
  return fs
    .readFileSync(p, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.args[0] === 's3' && c.args[1] === 'cp' && c.args[3].startsWith('s3://'))
    .map((c) => c.args[3].split('/').slice(3).join('/'))
}

describe.skipIf(!hasCmd('gpg') || !hasCmd('ar') || !hasCmd('python3'))(
  'publish-linux-repos-r2.sh',
  () => {
    let tempRoot
    let testKey
    let otherKey

    beforeAll(() => {
      tempRoot = fs.mkdtempSync(join(tmpdir(), 'orca-linux-repos-test-'))
      testKey = createTestGpgKey(tempRoot, 'test-pass-1234', '2y')
      otherKey = createTestGpgKey(tempRoot, '', '30d')
    })

    afterAll(() => {
      for (const k of [testKey, otherKey]) {
        if (k?.home) {
          spawnSync('gpgconf', ['--homedir', k.home, '--kill', 'gpg-agent'], { stdio: 'ignore' })
        }
      }
      if (tempRoot) {
        fs.rmSync(tempRoot, { recursive: true, force: true })
      }
    })

    const run = (args, { env = {}, binDir } = {}) =>
      spawnSync(SCRIPT_PATH, args, {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: binDir ? `${binDir}:${process.env.PATH}` : process.env.PATH,
          LINUX_REPO_GPG_PRIVATE_KEY: testKey.privateKey,
          LINUX_REPO_GPG_PASSPHRASE: testKey.passphrase,
          KEYRING_ASC_PATH: testKey.ascPath,
          KEYRING_GPG_PATH: testKey.gpgPath,
          ...env
        }
      })

    const pub = (tag, local, work, binDir, env = R2_ENV, extra = []) =>
      run(['--tag', tag, '--local-dir', local, '--work-dir', work, ...extra], { binDir, env })

    const putPkg = (r2, rel, buf) => {
      fs.mkdirSync(join(r2, rel, '..'), { recursive: true })
      fs.writeFileSync(join(r2, rel), buf)
    }
    const setupCase = (name, ver) => {
      const dir = join(tempRoot, name)
      const [local, binDir] = [join(dir, 'local'), join(dir, 'bin')]
      writeReleaseFixtures(local, ver)
      const mkSt = (s) => {
        const st = join(dir, s)
        createToolShims(binDir, st)
        return [st, join(st, 'r2')]
      }
      return { dir, local, binDir, mkSt }
    }

    it('rejects non-stable tags, .zst debs, bad manifests, wrong pkg names, and hides secret sentinel', () => {
      const dir = join(tempRoot, 'case-val')
      const binDir = join(dir, 'bin')
      createToolShims(binDir, join(dir, 'state'))

      for (const bad of ['v1.4.324-rc.1', 'android-v0.0.80', '1.4.324', 'v01.4.324']) {
        const res = run(['--tag', bad, '--dry-run'], { binDir })
        expect(res.status).not.toBe(0)
        expect(res.stderr).toContain('refusing non-stable tag')
      }

      const cases = [
        { id: 'zst', opts: { zstAmd64: true }, expected: 'zstd member' },
        { id: 'sha', opts: { corruptSha: true }, expected: 'sha512 mismatch' },
        { id: 'size', opts: { wrongSize: true }, expected: 'size mismatch' },
        { id: 'dup', opts: { dupKey: true }, expected: 'duplicate or empty key' },
        { id: 'unclosed', opts: { unclosedQuote: true }, expected: 'invalid YAML manifest' },
        { id: 'qdup', opts: { quotedDupKey: true }, expected: 'duplicate or empty key' },
        { id: 'debpkg', opts: { debPkg: 'evil-pkg' }, expected: 'DEB identity mismatch' },
        { id: 'rpmname', opts: { rpmName: 'evil-rpm' }, expected: 'RPM identity mismatch' }
      ]
      for (const { id, opts, expected } of cases) {
        const d = join(dir, `f-${id}`)
        writeReleaseFixtures(d, '1.4.324', opts)
        const res = pub('v1.4.324', d, join(dir, `w-${id}`), binDir, {}, ['--dry-run'])
        expect(res.status, id).not.toBe(0)
        expect(res.stderr, id).toContain(expected)
      }

      const sentinel = 'SENTINEL_SECRET_LEAK_9f8e7d6c'
      const okDir = join(dir, 'f-ok')
      writeReleaseFixtures(okDir, '1.4.324')
      const badKey = `-----BEGIN PGP PRIVATE KEY BLOCK-----\n${sentinel}\n-----END PGP PRIVATE KEY BLOCK-----\n`
      const leak = pub(
        'v1.4.324',
        okDir,
        join(dir, 'w-leak'),
        binDir,
        { LINUX_REPO_GPG_PRIVATE_KEY: badKey },
        ['--dry-run']
      )
      expect(leak.status).not.toBe(0)
      expect(leak.stderr).toContain('GPG key import failed')
      expect(leak.stdout + leak.stderr).not.toContain(sentinel)
    })

    it('fails closed with zero R2 writes on missing, empty, or mismatched keyring pins and warns on <90d expiry', () => {
      const dir = join(tempRoot, 'case-pins')
      const [local, state, binDir, empty] = ['local', 'state', 'bin', 'empty'].map((x) =>
        join(dir, x)
      )
      writeReleaseFixtures(local, '1.4.325')
      createToolShims(binDir, state)
      fs.writeFileSync(empty, '')

      const pinCases = [
        [join(dir, 'missing.asc'), testKey.gpgPath],
        [empty, testKey.gpgPath],
        [testKey.ascPath, empty],
        [otherKey.ascPath, otherKey.gpgPath],
        [testKey.ascPath, otherKey.gpgPath]
      ]
      for (let i = 0; i < pinCases.length; i += 1) {
        const env = {
          ...R2_ENV,
          KEYRING_ASC_PATH: pinCases[i][0],
          KEYRING_GPG_PATH: pinCases[i][1]
        }
        expect(pub('v1.4.325', local, join(dir, `w-${i}`), binDir, env).status).not.toBe(0)
      }
      expect(awsUploads(state)).toEqual([])

      const dryEnv = {
        LINUX_REPO_GPG_PRIVATE_KEY: otherKey.privateKey,
        LINUX_REPO_GPG_PASSPHRASE: '',
        KEYRING_ASC_PATH: otherKey.ascPath,
        KEYRING_GPG_PATH: otherKey.gpgPath
      }
      const dry = pub('v1.4.325', local, join(dir, 'w-dry'), binDir, dryEnv, ['--dry-run'])
      expect(dry.status, dry.stderr).toBe(0)
      expect(dry.stderr).toContain('WARNING: signing key')
      expect(dry.stderr).toContain('[dry-run] upload apt/dists/stable/InRelease')
    })

    it('publishes bottom-up, preserves immutable bytes on retry, protects >7d rollover & indexed pool, and rejects conflicts', () => {
      const dir = join(tempRoot, 'case-e2e')
      const [local, state, binDir] = ['local', 'state', 'bin'].map((x) => join(dir, x))
      const r2 = join(state, 'r2')
      writeReleaseFixtures(local, '1.4.327')
      createToolShims(binDir, state)

      const prevBh = seedSignedAptRepo(
        r2,
        ['1.4.320', '1.4.319', '1.4.318', '1.4.317', '1.4.316'],
        testKey
      )
      const prevMd = seedSignedRpmRoot(r2, testKey)
      const poolDir = join(r2, 'apt/pool/main/o/orca-ide')
      const rpmDir = join(r2, 'rpm/stable/packages')
      fs.mkdirSync(poolDir, { recursive: true })
      fs.mkdirSync(rpmDir, { recursive: true })
      for (let m = 316; m <= 326; m += 1) {
        fs.writeFileSync(join(poolDir, `orca-ide_1.4.${m}_amd64.deb`), `amd64-${m}`)
        fs.writeFileSync(join(poolDir, `orca-ide_1.4.${m}_arm64.deb`), `arm64-${m}`)
      }
      const putRpm = (v, arch) =>
        fs.writeFileSync(
          join(rpmDir, `orca-ide-${v}.${arch}.rpm`),
          signRpmWithKey(makeFakeRpm({ version: v, arch }), testKey, dir)
        )
      for (let m = 319; m <= 322; m += 1) {
        putRpm(`1.4.${m}`, 'x86_64')
        putRpm(`1.4.${m}`, 'aarch64')
      }
      putRpm('1.4.323', 'x86_64')

      const oldTs = '2026-01-01T00:00:00Z'
      const unrefBh = 'apt/dists/stable/main/binary-amd64/by-hash/SHA256/0000stale'
      const unrefMd = 'rpm/stable/repodata/0000stale-primary.xml.gz'
      fs.writeFileSync(join(r2, unrefBh), 'stale')
      fs.writeFileSync(join(r2, unrefMd), 'stale')
      fs.writeFileSync(
        join(state, 'r2-mtime.json'),
        JSON.stringify(
          Object.fromEntries([prevMd, unrefBh, unrefMd, ...prevBh].map((k) => [k, oldTs]))
        )
      )

      const res = pub('v1.4.327', local, join(dir, 'w1'), binDir)
      expect(res.status, res.stderr).toBe(0)

      const pkgTxt = fs.readFileSync(
        join(r2, 'apt/dists/stable/main/binary-amd64/Packages'),
        'utf8'
      )
      expect([...pkgTxt.matchAll(/^Version: (.+)$/gm)].map((m) => m[1])).toEqual([
        '1.4.327',
        '1.4.320',
        '1.4.319',
        '1.4.318',
        '1.4.317'
      ])
      expect(fs.existsSync(join(poolDir, 'orca-ide_1.4.317_amd64.deb'))).toBe(true)
      expect(fs.existsSync(join(poolDir, 'orca-ide_1.4.316_amd64.deb'))).toBe(false)
      expect([prevBh[0], prevMd].every((k) => fs.existsSync(join(r2, k)))).toBe(true)
      expect([unrefBh, unrefMd].some((k) => fs.existsSync(join(r2, k)))).toBe(false)

      const repomd = fs.readFileSync(join(r2, 'rpm/stable/repodata/repomd.xml'), 'utf8')
      const primaryRel = repomd.match(/href="(repodata\/[^"]+)"/)[1]
      const indexed = gunzipSync(fs.readFileSync(join(r2, 'rpm/stable', primaryRel)))
        .toString()
        .trim()
        .split('\n')
      expect(indexed).toContain('orca-ide-1.4.323.x86_64.rpm')
      expect(indexed).toContain('orca-ide-1.4.319.aarch64.rpm')
      expect(indexed).not.toContain('orca-ide-1.4.319.x86_64.rpm')

      const up1 = awsUploads(state)
      expect(up1.findLast((k) => k.startsWith('apt/'))).toBe('apt/dists/stable/InRelease')
      expect(up1.findLast((k) => k.startsWith('rpm/'))).toBe('rpm/stable/repodata/repomd.xml')

      const debKey = 'apt/pool/main/o/orca-ide/orca-ide_1.4.327_amd64.deb'
      const rpmKey = 'rpm/stable/packages/orca-ide-1.4.327.x86_64.rpm'
      const [debBefore, rpmBefore] = [debKey, rpmKey].map((k) => fs.readFileSync(join(r2, k)))
      expect(pub('v1.4.327', local, join(dir, 'w2'), binDir).status).toBe(0)
      expect(fs.readFileSync(join(r2, debKey))).toEqual(debBefore)
      expect(fs.readFileSync(join(r2, rpmKey))).toEqual(rpmBefore)
      const retryUp = awsUploads(state).slice(up1.length)
      expect(retryUp).not.toContain(debKey)
      expect(retryUp).not.toContain(rpmKey)

      for (const { id, opts, msg } of [
        {
          id: 'deb',
          opts: { extra: 'mutated' },
          msg: 'refusing to overwrite existing immutable DEB'
        },
        {
          id: 'rpm',
          opts: { rpmExtra: '1.4.32X' },
          msg: 'refusing to reuse conflicting immutable RPM'
        }
      ]) {
        const cdir = join(dir, `local-conflict-${id}`)
        writeReleaseFixtures(cdir, '1.4.327', opts)
        const before = awsUploads(state).length
        const r = pub('v1.4.327', cdir, join(dir, `w3-${id}`), binDir)
        expect(r.status, id).not.toBe(0)
        expect(r.stderr, id).toContain(msg)
        expect(awsUploads(state).slice(before), id).toEqual([])
      }
    }, 60_000)

    it('rejects unsigned prior RPM, failed VALIDSIG, tampered by-hash, and RPM-only regression', () => {
      const { dir, local, binDir, mkSt } = setupCase('case-safety', '1.4.330')
      const expectFailNoWrite = (r, st, msg) => {
        expect(r.status).not.toBe(0)
        expect(r.stderr).toContain(msg)
        expect(awsUploads(st)).toEqual([])
      }

      const [st1, r21] = mkSt('st1')
      const badRpm = makeFakeRpm({ version: '1.4.329', arch: 'x86_64' })
      putPkg(r21, 'rpm/stable/packages/orca-ide-1.4.329.x86_64.rpm', badRpm)
      expectFailNoWrite(
        pub('v1.4.330', local, join(dir, 'w1'), binDir),
        st1,
        'rpm --checksig failed'
      )

      const [st2, r22] = mkSt('st2')
      seedSignedAptRepo(r22, ['1.4.329'], otherKey)
      const r2a = pub('v1.4.330', local, join(dir, 'w2a'), binDir)
      expectFailNoWrite(r2a, st2, 'GPG VALIDSIG check failed')
      const bhs = seedSignedAptRepo(r22, ['1.4.329'], testKey)
      const bh256 = bhs.find((k) => k.includes('binary-amd64/by-hash/SHA256/'))
      fs.writeFileSync(join(r22, bh256), 'Package: orca-ide\nVersion: 1.4.329\n')
      const r2b = pub('v1.4.330', local, join(dir, 'w2b'), binDir)
      expectFailNoWrite(r2b, st2, 'failed SHA256 verification against signed InRelease')

      const [st3, r23] = mkSt('st3')
      const newR = signRpmWithKey(makeFakeRpm({ version: '1.4.331', arch: 'x86_64' }), testKey, dir)
      putPkg(r23, 'rpm/stable/packages/orca-ide-1.4.331.x86_64.rpm', newR)
      const r3 = pub('v1.4.330', local, join(dir, 'w3'), binDir)
      expectFailNoWrite(r3, st3, 'refusing to regress live RPM')
    }, 60_000)

    it('recovers interrupted APT and RPM promotions without losing prior metadata', () => {
      const { dir, local, binDir, mkSt } = setupCase('case-recovery', '1.4.330')
      const failOn = (k) => ({ ...R2_ENV, AWS_FAIL_ON_STAGE_UPLOAD_KEY: k })

      const [, r24] = mkSt('st4')
      seedSignedRpmRoot(r24, testKey, 'prev1111-primary.xml.gz')
      const rpmR = ['repomd.xml', 'repomd.xml.asc'].map((f) => join(r24, 'rpm/stable/repodata', f))
      const prevRpm = rpmR.map((p) => fs.readFileSync(p, 'utf8'))
      const f4 = failOn('rpm/stable/repodata/repomd.xml')
      const r4 = pub('v1.4.330', local, join(dir, 'w4'), binDir, f4)
      expect(r4.status).not.toBe(0)
      expect(r4.stderr).toContain('restoring previous RPM root metadata')
      expect(rpmR.map((p) => fs.readFileSync(p, 'utf8'))).toEqual(prevRpm)
      const verify = gpg(testKey.home, ['--status-fd', '1', '--verify', rpmR[1], rpmR[0]])
      expect(verify).toContain('[GNUPG:] VALIDSIG ')
      expect(verify).toContain(testKey.fpr)

      const [, r25] = mkSt('st5')
      const initPkg = join(r25, 'apt/dists/stable/main/binary-amd64/Packages')
      const f5 = failOn('apt/dists/stable/main/binary-amd64/Packages.gz')
      const r5a = pub('v1.4.330', local, join(dir, 'w5a'), binDir, f5)
      expect(r5a.status).not.toBe(0)
      expect(r5a.stderr).toContain('restoring previous APT root metadata')
      expect(fs.existsSync(initPkg)).toBe(false)
      putPkg(
        r25,
        'apt/dists/stable/main/binary-amd64/Packages',
        'Package: orca-ide\nVersion: 1.4.330\n'
      )
      const r5b = pub('v1.4.330', local, join(dir, 'w5b'), binDir)
      expect(r5b.status, r5b.stderr).toBe(0)
      expect(fs.readFileSync(initPkg, 'utf8')).toContain('Version: 1.4.330')

      const [, r26] = mkSt('st6')
      seedSignedAptRepo(r26, ['1.4.329'], testKey)
      const rels = [
        'main/binary-amd64/Packages',
        'main/binary-amd64/Packages.gz',
        'Release',
        'InRelease'
      ]
      const aptFiles = rels.map((k) => join(r26, 'apt/dists/stable', k))
      const prevApt = aptFiles.map((p) => fs.readFileSync(p))
      const f6 = failOn('apt/dists/stable/Release.gpg')
      const r6a = pub('v1.4.330', local, join(dir, 'w6a'), binDir, f6)
      expect(r6a.status).not.toBe(0)
      expect(r6a.stderr).toContain('restoring previous APT root metadata')
      expect(aptFiles.map((p) => fs.readFileSync(p))).toEqual(prevApt)
      fs.writeFileSync(aptFiles[0], 'Package: orca-ide\nVersion: 1.4.330\n')
      const r6b = pub('v1.4.330', local, join(dir, 'w6b'), binDir)
      expect(r6b.status, r6b.stderr).toBe(0)
      const merged6 = fs.readFileSync(aptFiles[0], 'utf8')
      expect(merged6).toContain('Version: 1.4.330')
      expect(merged6).toContain('Version: 1.4.329')
    }, 60_000)
  }
)

const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { loadArkts } = require('./arkts-source.cjs')
const bundleCompat = require('../../entry/src/main/ets/vendor/bundle-compat.js')

const sha256 = (value) => new Uint8Array(createHash('sha256').update(value).digest())
const fileIo = {
  OpenMode: {
    READ_ONLY: fs.constants.O_RDONLY,
    READ_WRITE: fs.constants.O_RDWR,
    CREATE: fs.constants.O_CREAT,
    TRUNC: fs.constants.O_TRUNC
  },
  mkdirSync: (name, recursive) => fs.mkdirSync(name, { recursive }),
  statSync: fs.statSync,
  accessSync: fs.existsSync,
  readTextSync: (name) => fs.readFileSync(name, 'utf8'),
  openSync: (name, mode) => ({ fd: fs.openSync(name, mode) }),
  readSync: (fd, data) => fs.readSync(fd, Buffer.from(data), 0, data.byteLength, null),
  writeSync: (fd, data) => fs.writeSync(fd, typeof data === 'string' ? data : Buffer.from(data)),
  closeSync: (file) => fs.closeSync(file.fd),
  fsyncSync: fs.fsyncSync,
  renameSync: fs.renameSync,
  unlinkSync: fs.unlinkSync
}
class RpcSuccess {
  constructor(id, result) {
    this.id = id
    this.result = result
  }
}
function manifest(content) {
  return {
    schemaVersion: 1,
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeProtocolVersion: 2,
    pageVersion: 3,
    buildId: 'same-build-id',
    entrypoint: 'index.html',
    desktopVersion: '1',
    routes: [],
    chunkBytes: 49152,
    rangeBytes: 0,
    assets: [
      {
        path: 'index.html',
        sha256: createHash('sha256').update(content).digest('hex'),
        byteLength: Buffer.byteLength(content),
        contentType: 'text/html'
      }
    ]
  }
}
function fetcher(root, content, options = {}) {
  const { WebBundleFetcher } = loadArkts('transport/WebBundleFetcher.ets', ['WebBundleFetcher'], {
    fs: fileIo,
    cryptoFramework: {
      createMd: () => {
        const hash = createHash('sha256')
        return {
          update: async ({ data }) => hash.update(data),
          digest: async () => ({ data: hash.digest() })
        }
      }
    },
    fflateModule: require('../../entry/src/main/ets/vendor/fflate-umd.js'),
    RpcSuccess,
    bundleCompat,
    sha256,
    utf8Encode: (value) => new TextEncoder().encode(value),
    base64Decode: (value) => new Uint8Array(Buffer.from(value, 'base64'))
  })
  const client = {
    request: async (method, params) => {
      const id = 'reply'
      if (method === 'status.get') {
        return new RpcSuccess(
          id,
          JSON.stringify(
            options.status ?? {
              protocolVersion: 3,
              minCompatibleMobileVersion: 2,
              capabilities: ['mobileWeb.bundle.v1']
            }
          )
        )
      }
      if (method === 'mobileWeb.bundle.manifest') {
        options.onManifest?.()
        return new RpcSuccess(
          id,
          JSON.stringify({ manifest: { ...manifest(content), ...options.manifest } })
        )
      }
      const request = JSON.parse(params)
      if (options.window) {
        return new RpcSuccess(id, JSON.stringify(await options.window(method, request)))
      }
      return new RpcSuccess(
        id,
        JSON.stringify({ ...request, dataBase64: Buffer.from(content).toString('base64') })
      )
    }
  }
  return new WebBundleFetcher(client, { cacheDir: root })
}

test('two desktop bundles with the same build id cannot reuse each other’s code', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-bundle-cache-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  await fetcher(root, 'desktop A bundle').ensureBundle(manifest('desktop A bundle'))
  const second = await fetcher(root, 'desktop B bundle').ensureBundle(manifest('desktop B bundle'))
  assert.equal(fs.readFileSync(path.join(second, 'index.html'), 'utf8'), 'desktop B bundle')
})

test('a completion marker does not hide an evicted bundle asset', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-bundle-cache-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const loader = fetcher(root, 'complete bundle')
  const directory = await loader.ensureBundle(manifest('complete bundle'))
  fs.unlinkSync(path.join(directory, 'index.html'))
  const restored = await loader.ensureBundle(manifest('complete bundle'))
  assert.equal(fs.readFileSync(path.join(restored, 'index.html'), 'utf8'), 'complete bundle')
})

test('retry replaces an unusable generation without changing another cached generation or open file', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-bundle-cache-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const loader = fetcher(root, 'normal bundle')
  const offered = manifest('normal bundle')
  const directory = await loader.ensureBundle(offered)
  const asset = path.join(directory, 'index.html')
  const other = manifest('cached fallback')
  const otherDirectory = await fetcher(root, 'cached fallback').ensureBundle(other)
  fs.writeFileSync(asset, 'faulty bundle')
  // Windows refuses to replace a file a reader holds open. HarmonyOS renames as POSIX does and
  // keeps that reader on the content it opened, so only there is the reader held across the retry.
  const openAsset = process.platform === 'win32' ? null : fs.openSync(asset, 'r')
  try {
    loader.constructor.invalidateCompletedBundle({ cacheDir: root }, offered)
    assert.equal(loader.completedDirectory(offered), null)
    await loader.ensureBundle(offered)
    assert.equal(fs.readFileSync(asset, 'utf8'), 'normal bundle')
    if (openAsset !== null) {
      assert.equal(fs.readFileSync(openAsset, 'utf8'), 'faulty bundle')
    }
    assert.equal(loader.completedDirectory(other), otherDirectory)
    assert.equal(
      fs.readFileSync(path.join(otherDirectory, 'index.html'), 'utf8'),
      'cached fallback'
    )
  } finally {
    if (openAsset !== null) {
      fs.closeSync(openAsset)
    }
  }
})

test('cold offline startup can reopen only the verified bundle for this pairing', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-bundle-cache-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const context = { cacheDir: root }
  const hostA = 'a'.repeat(32)
  const hostB = 'b'.repeat(32)
  const online = fetcher(root, 'desktop A offline bundle')
  const installed = await online.fetchManifest()
  const directory = await online.ensureBundle(installed)
  online.constructor.rememberPairedBundle(context, hostA, 100, installed)

  const offline = fetcher(root, 'unrelated response').constructor
  const restored = offline.readPairedBundle(context, hostA, 100)
  assert.equal(restored.directory, directory)
  assert.equal(
    fs.readFileSync(path.join(restored.directory, 'index.html'), 'utf8'),
    'desktop A offline bundle'
  )
  assert.equal(offline.readPairedBundle(context, hostB, 100), null)
  assert.equal(offline.readPairedBundle(context, hostA, 200), null)
  fs.unlinkSync(path.join(directory, 'index.html'))
  assert.equal(offline.readPairedBundle(context, hostA, 100), null)

  await online.ensureBundle(installed)
  offline.forgetPairedBundle(context, hostA)
  assert.equal(offline.readPairedBundle(context, hostA, 100), null)
})

test('a downloaded replacement is ready for the next entry while offline still opens the last painted bundle', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-bundle-cache-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const context = { cacheDir: root }
  const host = 'a'.repeat(32)
  const first = fetcher(root, 'working page')
  const working = await first.fetchManifest()
  const active = await first.ensureBundle(working)
  first.constructor.rememberPairedBundle(context, host, 100, working)

  const next = fetcher(root, 'new workspace page')
  const offered = await next.fetchManifest()
  assert.equal(next.completedDirectory(offered), null)
  const staged = await next.ensureBundle(offered)
  assert.equal(next.completedDirectory(offered), staged)
  assert.notEqual(staged, active)
  assert.equal(next.constructor.readPairedBundle(context, host, 100).directory, active)
  fs.unlinkSync(path.join(staged, 'index.html'))
  assert.equal(next.completedDirectory(offered), null)
  assert.equal(next.constructor.readPairedBundle(context, host, 100).directory, active)
})

test('Home can claim an older paired desktop’s cached page after a memory warning cools down', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-bundle-cache-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const context = { cacheDir: root }
  const host = { id: 'a'.repeat(32), lastConnected: 100 }
  const hosts = [{ id: 'b'.repeat(32), lastConnected: 200 }, host]
  const loader = fetcher(root, 'paired page')
  const installed = await loader.fetchManifest()
  const directory = await loader.ensureBundle(installed)
  loader.constructor.rememberPairedBundle(context, host.id, host.lastConnected, installed)

  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const {
    enterHomePrewarm,
    leaveHomePrewarm,
    scheduleHomePrewarm,
    claimHomeDocument,
    dropPrewarmForMemoryPressure
  } = loadArkts(
    'webshell/HomeShellPrewarm.ets',
    [
      'enterHomePrewarm',
      'leaveHomePrewarm',
      'scheduleHomePrewarm',
      'claimHomeDocument',
      'dropPrewarmForMemoryPressure'
    ],
    {
      appManager: { isRamConstrainedDevice: async () => false },
      systemDateTime: { TimeType: { ACTIVE: 1 }, getUptime: () => Date.now() },
      webview: { WebviewController: { initializeWebEngine() {} } },
      WebBundleFetcher: loader.constructor,
      ShellDocument: class {
        constructor(_manifest, dir) {
          this.baseDir = dir
        }
        prepare() {}
        isReady() {
          return true
        }
        dispose() {}
      }
    }
  )
  const advance = async (ms) => {
    t.mock.timers.tick(ms)
    await new Promise(setImmediate)
  }
  enterHomePrewarm()
  scheduleHomePrewarm({}, context, hosts)
  await advance(1000)
  dropPrewarmForMemoryPressure()
  assert.equal(claimHomeDocument(host, directory), null)
  leaveHomePrewarm()
  enterHomePrewarm()
  scheduleHomePrewarm({}, context, hosts)
  await advance(1000)
  assert.equal(claimHomeDocument(host, directory), null)
  await advance(179_000)
  assert.equal(claimHomeDocument(host, directory)?.baseDir, directory)
})

test('compatibility distinguishes desktop updates, app updates and stale workspace bundles', async () => {
  let requestedManifest = false
  const noBundle = fetcher('', '', {
    status: { protocolVersion: 3, minCompatibleMobileVersion: 2, capabilities: [] },
    onManifest: () => {
      requestedManifest = true
    }
  })
  await assert.rejects(noBundle.fetchManifest(), {
    remedy: 'desktop',
    message: 'bundle-unavailable'
  })
  assert.equal(requestedManifest, false)
  await assert.rejects(fetcher('', '', { manifest: { schemaVersion: 2 } }).fetchManifest(), {
    remedy: 'mobile',
    message: 'bundle-shell-too-old'
  })
  await assert.rejects(fetcher('', '', { manifest: { pageVersion: 0 } }).fetchManifest(), {
    remedy: 'desktop',
    message: 'bundle-incompatible'
  })
  await assert.rejects(
    fetcher('', '', { manifest: { runtimeProtocolVersion: 1 } }).fetchManifest(),
    { remedy: 'workspace', message: 'bundle-incompatible' }
  )
})

test('uses compressed ranges even when the desktop advertises equal range and legacy chunk sizes', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-equal-window-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const content = 'paired workspace'.repeat(50)
  const offered = manifest(content)
  offered.rangeBytes = offered.chunkBytes
  const loader = fetcher(root, content, {
    window(method, request) {
      assert.equal(method, 'mobileWeb.bundle.range')
      return {
        ...request,
        encoding: 'gzip',
        dataBase64: require('node:zlib').gzipSync(content).toString('base64')
      }
    }
  })
  const directory = await loader.ensureBundle(offered)
  assert.equal(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'), content)
})

test('an update fetches changed and damaged files and re-verifies matching files from the paired generation', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-bundle-update-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const old = manifest('old page')
  old.assets.push(
    { ...manifest('unchanged').assets[0], path: 'a.js' },
    { ...manifest('intact').assets[0], path: 'b.js' }
  )
  const bodies = { 'index.html': 'old page', 'a.js': 'unchanged', 'b.js': 'intact' }
  const reads = []
  const loader = fetcher(root, '', {
    window(_method, request) {
      reads.push(request.path)
      return { ...request, dataBase64: Buffer.from(bodies[request.path]).toString('base64') }
    }
  })
  const directory = await loader.ensureBundle(old)
  fs.writeFileSync(path.join(directory, 'b.js'), 'broken')
  // The same length as what it replaces: only a hash tells reusing the damaged file from fetching it again.
  assert.equal(Buffer.byteLength('broken'), Buffer.byteLength(bodies['b.js']))
  reads.length = 0
  bodies['index.html'] = 'updated page'
  const updated = manifest('updated page')
  updated.assets.push(...old.assets.slice(1))
  const result = await loader.ensureBundle(updated, undefined, { manifest: old, directory })
  assert.deepEqual(reads.sort(), ['b.js', 'index.html'])
  assert.equal(fs.readFileSync(path.join(result, 'a.js'), 'utf8'), 'unchanged')
  assert.equal(fs.readFileSync(path.join(result, 'b.js'), 'utf8'), 'intact')
  assert.equal(fs.readFileSync(path.join(directory, 'index.html'), 'utf8'), 'old page')
})

test('overlapping bundle updates stay within the desktop read budget and drain failed reads before retry', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-window-admission-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const first = manifest('content')
  const baseAsset = first.assets[0]
  first.assets.push(...['a.js', 'b.js', 'c.js', 'd.js'].map((path) => ({ ...baseAsset, path })))
  const second = { ...first, buildId: 'other-generation' }
  // The asset that fails and the other reads of its generation wait on separate gates. Only then can the
  // test tell a loader that waits for outstanding reads from one that fails fast and reads on.
  const gate = () => {
    let release
    const opened = new Promise((resolve) => {
      release = resolve
    })
    return { opened, release }
  }
  const failing = gate()
  const siblings = gate()
  let active = 0
  let pendingFirst = 0
  let secondReads = 0
  let corrupt = true
  const loader = fetcher(root, 'content', {
    async window(_method, request) {
      active++
      const firstGeneration = request.buildId === first.buildId
      const fails = firstGeneration && request.path === 'index.html'
      if (firstGeneration) {
        pendingFirst++
      } else {
        secondReads++
      }
      try {
        if (active > 4) {
          throw new Error('desktop refused excess concurrent reads')
        }
        if (firstGeneration) {
          await (fails ? failing.opened : siblings.opened)
        }
        if (!firstGeneration && pendingFirst > 0) {
          throw new Error('previous generation still has outstanding reads')
        }
        const bad = corrupt && fails
        return {
          ...request,
          dataBase64: Buffer.from(bad ? 'invalid' : 'content').toString('base64')
        }
      } finally {
        if (firstGeneration) {
          pendingFirst--
        }
        active--
      }
    }
  })
  let firstAnswered = false
  const firstInstall = loader.ensureBundle(first)
  // Whether the first install has answered its caller, which its reads still being open says nothing about.
  const answered = firstInstall.then(
    () => {
      firstAnswered = true
    },
    () => {
      firstAnswered = true
    }
  )
  const failed = assert.rejects(firstInstall, /sha256 mismatch/)
  const queued = loader.ensureBundle(second)
  await new Promise(setImmediate)
  failing.release()
  await new Promise(setImmediate)
  // The bad asset is back and its siblings are not: the first install is still open, so the second has
  // read nothing.
  assert.ok(pendingFirst > 0)
  assert.equal(secondReads, 0)
  // Nor has it told its caller it failed: the bad file is not reported while its siblings are outstanding.
  assert.equal(firstAnswered, false)
  siblings.release()
  await failed
  await answered
  await queued
  assert.ok(secondReads > 0)
  assert.equal(loader.completedDirectory(first), null)
  corrupt = false
  await loader.ensureBundle(first)
  assert.ok(loader.completedDirectory(first))
})

test('an interrupted cold sync rechecks committed assets and requests only missing or damaged files', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-resume-bundle-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const offered = manifest('asset')
  const template = offered.assets[0]
  for (const path of ['one.js', 'two.js', 'three.js', 'last.js']) {
    offered.assets.push({ ...template, path })
  }
  let interrupted = true
  const requests = []
  const loader = fetcher(root, 'asset', {
    async window(_method, req) {
      requests.push(req.path)
      if (interrupted && req.path === 'last.js') {
        throw new Error('socket closed')
      }
      return { ...req, dataBase64: Buffer.from('asset').toString('base64') }
    }
  })
  await assert.rejects(loader.ensureBundle(offered), /socket closed/)
  assert.equal(loader.completedDirectory(offered), null)
  // The loader joins with '/', as the device does, on top of the root as it was given.
  const directory = `${root}/webshell/${fs.readdirSync(path.join(root, 'webshell'))[0]}`
  fs.writeFileSync(path.join(directory, 'one.js'), 'wrong')
  interrupted = false
  requests.length = 0
  const reopened = await loader.ensureBundle(offered)
  assert.equal(reopened, directory)
  assert.deepEqual(requests.sort(), ['last.js', 'one.js'])
  assert.equal(fs.readFileSync(path.join(directory, 'one.js'), 'utf8'), 'asset')
  assert.equal(loader.completedDirectory(offered), directory)
})

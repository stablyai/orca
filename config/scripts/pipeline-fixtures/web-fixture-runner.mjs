import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, readFileSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const digestEntries = (entries) =>
  sha256(JSON.stringify([...entries].map(([name, bytes]) => [name, sha256(bytes)]).sort()))

async function fileDigest(path) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk)
  }
  return digest.digest('hex')
}

async function directoryIdentity(path) {
  const stat = await lstat(path, { bigint: true })
  return stat.isDirectory() ? sha256(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}`) : null
}

async function buildFixture(vite, root, revision, invalid, proof, signal) {
  signal.throwIfAborted()
  const index =
    '<!doctype html><meta charset="utf-8"><title>Web fixture</title><script type="module" src="/app.js"></script>'
  const source = invalid
    ? 'export const invalid = ;'
    : `const output = document.createElement('output')
output.dataset.revision = ${JSON.stringify(revision)}
output.textContent = 'fixture-ready'
document.body.append(output)`
  const inputs = new Map([
    ['index.html', index],
    ['app.js', source]
  ])
  proof.revision = revision
  await mkdir(root, { mode: 0o700 })
  await Promise.all(
    [...inputs].map(([name, bytes]) => writeFile(join(root, name), bytes, { flag: 'wx' }))
  )
  proof.inputDigest = digestEntries(
    await Promise.all(
      [...inputs.keys()].map(async (name) => [name, await readFile(join(root, name))])
    )
  )
  const bundle = await vite
    .build({
      root,
      configFile: false,
      envFile: false,
      publicDir: false,
      logLevel: 'silent',
      build: { write: false, minify: true, modulePreload: false }
    })
    .catch(() => null)
  signal.throwIfAborted()
  if (!bundle || Array.isArray(bundle)) {
    return null
  }
  const files = new Map(
    bundle.output.map((file) => [
      `/${file.fileName}`,
      Buffer.from(file.type === 'chunk' ? file.code : file.source)
    ])
  )
  const script = [...files.keys()].find((name) => extname(name) === '.js')
  if (!files.has('/index.html') || !script) {
    throw new Error('fixture_bundle_incomplete')
  }
  proof.buildDigest = digestEntries(files)
  return { files, script, digest: proof.buildDigest, revision }
}

async function serveBuild(bundle, signal, owned) {
  const instanceId = randomUUID()
  const server = createServer((request, response) => {
    const path = request.url === '/' ? '/index.html' : request.url
    const bytes = bundle.files.get(path)
    response.writeHead(bytes ? 200 : 404, {
      'cache-control': 'no-store',
      'content-type': extname(path) === '.js' ? 'text/javascript' : 'text/html',
      'content-security-policy': "default-src 'none'; script-src 'self'",
      'x-fixture-instance': instanceId,
      'x-fixture-build': bundle.digest
    })
    response.end(bytes)
  })
  server.listen({ host: '127.0.0.1', port: 0, signal })
  owned.closeServer = async () => {
    if (!server.listening) {
      return true
    }
    server.closeAllConnections()
    return new Promise((resolve) => server.close((error) => resolve(!error)))
  }
  await once(server, 'listening', { signal })
  const { port } = server.address()
  return { instanceId, port, origin: `http://127.0.0.1:${port}` }
}

async function observeBuild(page, expected, actual, target, evidence) {
  const script = page.waitForResponse(`${target.origin}${actual.script}`, { timeout: 5_000 })
  script.catch(() => {})
  const document = await page.goto(target.origin, { waitUntil: 'load', timeout: 5_000 })
  const asset = await script
  const addresses = await Promise.all([document?.serverAddr(), asset.serverAddr()])
  if (
    !document?.ok() ||
    !asset.ok() ||
    !addresses.every(
      (address) => address?.ipAddress === '127.0.0.1' && address.port === target.port
    ) ||
    document.headers()['x-fixture-instance'] !== target.instanceId ||
    asset.headers()['x-fixture-instance'] !== target.instanceId
  ) {
    return 'target_unverified'
  }
  const observed = digestEntries([
    ['/index.html', await document.body()],
    [actual.script, await asset.body()]
  ])
  evidence.observedBuildDigest = observed
  if (
    observed !== expected.digest ||
    document.headers()['x-fixture-build'] !== observed ||
    asset.headers()['x-fixture-build'] !== observed
  ) {
    return 'stale_build'
  }
  const output = page.locator('output[data-revision]')
  evidence.observedRevision = await output.getAttribute('data-revision', { timeout: 5_000 })
  return evidence.observedRevision === expected.revision ? 'ready' : 'stale_build'
}

async function runFixture(input, evidence, owned, signal) {
  const { viewport } = input
  const [vitePath, viteDigest, playwrightPath, playwrightDigest, chromiumPath, chromiumDigest] =
    process.argv.slice(2)
  try {
    const digests = await Promise.all([vitePath, playwrightPath, chromiumPath].map(fileDigest))
    if (digests.join(':') !== [viteDigest, playwrightDigest, chromiumDigest].join(':')) {
      return 'toolchain_unavailable'
    }
  } catch {
    return 'toolchain_unavailable'
  }
  const [vite, playwright] = await Promise.all(
    [vitePath, playwrightPath].map((path) => import(pathToFileURL(path).href))
  )
  const { chromium } = playwright.default ?? playwright
  evidence.viteVersion = vite.version
  owned.directory = await mkdtemp(join(tmpdir(), 'orca-web-fixture-'))
  owned.identity = await directoryIdentity(owned.directory)
  evidence.folderInstanceId = owned.identity
  const profile = join(owned.directory, 'profile')
  await mkdir(profile, { mode: 0o700 })
  evidence.profileId = await directoryIdentity(profile)

  const priorMode = input.scenario === 'stale-build' || input.scenario === 'build-fail'
  const prior = priorMode
    ? await buildFixture(
        vite,
        join(owned.directory, 'previous'),
        'previous',
        false,
        evidence,
        signal
      )
    : null
  if (priorMode && !prior) {
    return 'build_failed'
  }
  let target = prior && (await serveBuild(prior, signal, owned))
  evidence.target = target
  evidence.previousBuildDigest = prior?.digest ?? null
  evidence.buildDigest = null
  const expected = await buildFixture(
    vite,
    join(owned.directory, 'current'),
    'current',
    input.scenario === 'build-fail',
    evidence,
    signal
  )
  if (!expected) {
    return 'build_failed'
  }
  target ??= await serveBuild(expected, signal, owned)
  evidence.target = target
  signal.throwIfAborted()
  const browserInstance = randomUUID()
  const instanceArg = `--orca-fixture-instance=${browserInstance}`
  owned.browserAttempted = true
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: chromiumPath,
    headless: true,
    chromiumSandbox: true,
    timeout: 8_000,
    viewport,
    deviceScaleFactor: 1,
    args: ['--enable-automation', '--no-proxy-server', instanceArg],
    env: { ORCA_BACKGROUND_LAUNCH: '1', HOME: profile, TMPDIR: profile }
  })
  owned.closeBrowser = () => context.close().then(() => true)
  const abortBrowser = () => void owned.closeBrowser().catch(() => {})
  signal.addEventListener('abort', abortBrowser, { once: true })
  signal.throwIfAborted()
  context.on('close', () => {
    owned.crashed = true
  })
  const page = context.pages()[0]
  page.on('crash', () => {
    owned.crashed = true
  })
  page.setDefaultTimeout(5_000)
  evidence.viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === target.origin ? route.continue() : route.abort()
  )
  const cdp = await context.newCDPSession(page)
  const [{ targetInfo }, version, { arguments: browserArgs }] = await Promise.all([
    cdp.send('Target.getTargetInfo'),
    cdp.send('Browser.getVersion'),
    cdp.send('Browser.getBrowserCommandLine')
  ])
  if (!browserArgs.includes(instanceArg) || !browserArgs.includes(`--user-data-dir=${profile}`)) {
    return 'target_unverified'
  }
  evidence.browser = {
    instanceId: browserInstance,
    pageId: targetInfo.targetId,
    version: version.product
  }
  const readiness = await observeBuild(page, expected, prior ?? expected, target, evidence)
  signal.throwIfAborted()
  if (readiness !== 'ready') {
    return readiness
  }
  if (evidence.viewport.width !== viewport.width || evidence.viewport.height !== viewport.height) {
    return 'target_unverified'
  }
  const value = (await page.locator('output[data-revision="current"]').textContent()) ?? ''
  signal.throwIfAborted()
  if (owned.crashed) {
    return 'crash'
  }
  const wanted = input.scenario === 'assertion-fail' ? 'different-value' : 'fixture-ready'
  evidence.assertion = { expected: wanted, actual: value }
  return value === wanted ? 'passed' : 'assertion_failed'
}

async function cleanup(owned) {
  const close = async (fn) => !fn || fn().catch(() => false)
  const endpointClosed = await close(owned.closeServer)
  const browserStopped =
    !owned.browserAttempted || Boolean(owned.closeBrowser && (await close(owned.closeBrowser)))
  let folderRemoved = false
  if (owned.directory && owned.identity && browserStopped && endpointClosed) {
    try {
      if ((await directoryIdentity(owned.directory)) === owned.identity) {
        await rm(owned.directory, { recursive: true })
        folderRemoved = await lstat(owned.directory).then(
          () => false,
          (error) => error.code === 'ENOENT'
        )
      }
    } catch {
      // A missing or replaced directory has no owned removal proof.
    }
  }
  return { endpointClosed, browserStopped, folderRemoved }
}

async function main() {
  const cancelled = new AbortController()
  const stop = () => cancelled.abort()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  const input = JSON.parse(readFileSync(0, 'utf8'))
  const owned = {}
  const evidence = {
    inputDigest: null,
    buildDigest: null,
    observedBuildDigest: null,
    previousBuildDigest: null,
    revision: null,
    observedRevision: null,
    viteVersion: null,
    folderInstanceId: null,
    target: null,
    profileId: null,
    browser: null,
    viewport: null,
    assertion: null
  }
  let reason
  try {
    reason = await runFixture(input, evidence, owned, cancelled.signal)
  } catch {
    reason = cancelled.signal.aborted ? 'cancelled' : owned.crashed ? 'crash' : 'runner_unavailable'
  }
  const cleanupProof = await cleanup(owned)
  const observed = Object.fromEntries(
    Object.entries(evidence).filter(([, value]) => value !== null)
  )
  process.stdout.write(
    JSON.stringify({ input, report: { reason, ...observed, cleanup: cleanupProof } })
  )
}

await main()

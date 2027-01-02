// Opens covered routes in the built phone page (WebKit, mock host) and fails if any route faults,
// stops painting, hits an unmocked RPC, or crashes on re-render.
// Only the built page runs React Compiler's output, so source tests cannot see what it breaks.
import { EventEmitter, once } from 'node:events'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import * as esbuild from 'esbuild'
import { chromium, webkit } from 'playwright-core'
import {
  contentTypeForExtension,
  MOBILE_WEB_BUNDLE_ENTRYPOINT,
  mobileWebBundleBrotliPath
} from '../../build/mobile-web-app/mobile-web-bundle-manifest.mjs'
import { MOBILE_WEB_PAGE_ROUTES } from '../../build/mobile-web-app/mobile-web-page-routes.mjs'
import { createNativeVerbAnswers } from './mock-shell-native-verbs.mjs'
import { appPageFacts } from './mobile-web-app-page-scenarios.mjs'
import {
  MOBILE_WEB_SESSION_SCENARIOS,
  assertRouteCoverageCompleteness
} from './mobile-web-session-scenarios.mjs'

const projectDir = fileURLToPath(new URL('../../../..', import.meta.url))
const SCENARIO_TIMEOUT_MS = 60_000
const ACTION_TIMEOUT_MS = 15_000
// A full-screen scenario waits seven round trips plus setup and three gestures.
const MAX_SCROLL_RTT_MS = 5_000

function parseCliArgs(argv) {
  const options = {
    bundleDir: null,
    scenarios: null,
    artifactsDir: process.env.ORCA_MOBILE_WEB_CHECK_ARTIFACTS_DIR ?? null,
    browser: process.env.ORCA_MOBILE_WEB_CHECK_BROWSER ?? 'webkit',
    executablePath: process.env.ORCA_MOBILE_WEB_CHECK_EXECUTABLE ?? null
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--measure-scroll') {
      const value = argv[++i]?.trim() ?? ''
      if (!/^\d+$/.test(value) || Number(value) > MAX_SCROLL_RTT_MS) {
        throw new Error(
          `--measure-scroll requires a whole number from 0 to ${MAX_SCROLL_RTT_MS} ms`
        )
      }
      options.scrollRttMs = Number(value)
    } else if (arg === '--scenarios' && argv[i + 1]) {
      options.scenarios = argv[++i]
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    } else if (arg === '--artifacts-dir' && argv[i + 1]) {
      options.artifactsDir = argv[++i]
    } else if (arg === '--browser' && argv[i + 1]) {
      options.browser = argv[++i]
    } else if (arg === '--executable-path' && argv[i + 1]) {
      options.executablePath = argv[++i]
    } else if (!arg.startsWith('--')) {
      options.bundleDir = arg
    }
  }
  return options
}

async function buildMockHostUrl() {
  const { outputFiles } = await esbuild.build({
    stdin: {
      contents: `
        export { handleRequest, resetMockHostState } from './mobile/scripts/mock-server-rpc-handlers'
        export {
          BRIDGE_NATIVE_GRANTS,
          createBridgeInitFrame
        } from './mobile/src/mobile-web-shell/bridge/protocol/bridge-init-frame'
        export {
          BRIDGE_APP_PAGE_GRANT,
          BRIDGE_APP_VERB
        } from './mobile/src/mobile-web-shell/bridge/app-page/bridge-app-page-names'
        export {
          readComputerFrame,
          tagComputerFrame
        } from './mobile/src/mobile-web-shell/bridge/app-page/computer-frames'
      `,
      resolveDir: projectDir
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'warning'
  })
  const { buffer, byteOffset, byteLength } = outputFiles[0].contents
  const source = Buffer.from(buffer, byteOffset, byteLength).toString('base64')
  return `data:text/javascript;base64,${source}`
}

async function loadAsset(bundleDir, asset) {
  // WebKit does not decode the shipped .br copies over plain HTTP.
  const bytes =
    asset.brotliByteLength === undefined
      ? await readFile(join(bundleDir, asset.path))
      : brotliDecompressSync(await readFile(join(bundleDir, mobileWebBundleBrotliPath(asset.path))))
  return { bytes, contentType: contentTypeForExtension(extname(asset.path).slice(1)) }
}

async function servePage(bundleDir) {
  const manifest = JSON.parse(await readFile(join(bundleDir, 'manifest.json'), 'utf8'))
  const assets = new Map()
  for (const asset of [...manifest.assets, ...(manifest.app?.assets ?? [])]) {
    assets.set(`/${asset.path}`, { asset, pending: null })
  }
  const server = createServer(async (request, response) => {
    const pathname = (request.url ?? '/').split('?')[0]
    const key = pathname === '/' ? `/${MOBILE_WEB_BUNDLE_ENTRYPOINT}` : pathname
    const entry = assets.get(key)
    if (!entry) {
      response.writeHead(404).end()
      return
    }
    // Two fresh contexts can request the same script before its first read completes.
    entry.pending ??= loadAsset(bundleDir, entry.asset)
    const { bytes, contentType } = await entry.pending
    response.writeHead(200, { 'content-type': contentType }).end(bytes)
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  return {
    server,
    origin: `http://127.0.0.1:${String(server.address().port)}`
  }
}

function createMockSocket() {
  const emitter = new EventEmitter()
  return Object.assign(emitter, {
    OPEN: 1,
    readyState: 1,
    close() {
      this.readyState = 3
      this.emit('close')
    }
  })
}

async function launchBrowser(browserName, executablePath) {
  const launchOptions = executablePath ? { executablePath } : {}
  if (browserName === 'chromium') {
    return chromium.launch(launchOptions)
  }
  if (browserName === 'webkit') {
    return webkit.launch(launchOptions)
  }
  throw new Error(`Unsupported --browser value: ${browserName}`)
}

/** Runs in the page: keeps its last touches for a failure's log. */
function recordTaps() {
  const taps = []
  const describe = (element) => {
    const { left, top, width, height } = element.getBoundingClientRect()
    return {
      role: element.getAttribute('role') ?? element.tagName.toLowerCase(),
      label: (element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 40),
      box: [left, top, width, height].map(Math.round),
      checked: element.getAttribute('aria-checked'),
      disabled: element.getAttribute('aria-disabled') === 'true' || element.disabled === true
    }
  }
  const radios = () => [...document.querySelectorAll('[role="radio"]')].map(describe)
  const note = (event) => {
    const { target } = event
    const control =
      target instanceof Element &&
      (target.closest('a, button, input, textarea, [role], [tabindex]') ?? target)
    taps.push({
      event,
      target: control ? describe(control) : null,
      radios: event.type === 'click' ? radios() : undefined
    })
    if (taps.length > 50) {
      taps.shift()
    }
  }
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    window.addEventListener(type, note, { capture: true, passive: true })
  }
  globalThis.__orcaReadTaps = () => ({
    taps: taps.map(({ event, ...tap }) => ({
      at: performance.timeOrigin + event.timeStamp,
      type: event.type,
      x: event.clientX,
      y: event.clientY,
      // Read only now: the page's own tap guard runs after this listener.
      defaultPrevented: event.defaultPrevented,
      ...tap
    })),
    radios: radios()
  })
}

async function readTapLog(page, startedAt) {
  const read = await Promise.race([
    page.evaluate(() => globalThis.__orcaReadTaps?.()).catch(() => undefined),
    // A stuck page never answers.
    new Promise((resolve) => setTimeout(resolve, 5_000))
  ])
  if (!read) {
    return ['unavailable']
  }
  const show = ({ role, label, box, checked, disabled }) =>
    `${role} "${label}" box=${box.join(',')} checked=${checked} disabled=${disabled}`
  return [
    ...read.taps.flatMap(({ at, type, x, y, defaultPrevented, target, radios = [] }) => [
      `+${Math.round(at - startedAt)}ms ${type} ${Math.round(x)},${Math.round(y)} defaultPrevented=${defaultPrevented} on ${target ? show(target) : 'no element'}`,
      ...radios.map((radio) => `    at click: ${show(radio)}`)
    ]),
    ...read.radios.map((radio) => `at failure: ${show(radio)}`)
  ]
}

async function saveFailureArtifacts(
  artifactsDir,
  scenarioId,
  page,
  { pageLog, rpcLog, tapLog },
  error
) {
  if (!artifactsDir) {
    return
  }
  await mkdir(artifactsDir, { recursive: true })
  const logBody = [
    `Scenario: ${scenarioId}`,
    `Error: ${error.stack ?? error.message}`,
    '',
    '--- RPC log ---',
    ...rpcLog,
    '',
    '--- Taps (box = left,top,width,height) ---',
    ...tapLog,
    '',
    '--- Console log ---',
    ...pageLog
  ].join('\n')
  await writeFile(join(artifactsDir, `${scenarioId}.log`), logBody, 'utf8')
  await page
    .screenshot({ path: join(artifactsDir, `${scenarioId}.png`), fullPage: true, timeout: 5_000 })
    .catch(() => undefined)
}

/** The document's first frame and, on one of the app's own pages, the one for its computer. */
function createInitFrames(scenario, connection, mockHost) {
  const { BRIDGE_NATIVE_GRANTS, createBridgeInitFrame } = mockHost
  const { pathname } = scenario.initialRoute
  const host = { id: 'mock-host', name: 'Mock Mac', endpoint: 'ws://mock-host', lastConnected: 1 }
  const fields = {
    sessionId: `mock-${scenario.id}`,
    buildId: 'mock-build',
    connection,
    granted: BRIDGE_NATIVE_GRANTS,
    storage: scenario.initialStorage ?? {},
    uiLocale: 'en',
    ownsHostArea: true
  }
  const computerInit = createBridgeInitFrame({
    ...fields,
    route: pathname.startsWith('/h/') ? scenario.initialRoute : { pathname: '/h/mock-host' },
    pageRoutes: MOBILE_WEB_PAGE_ROUTES.map((route) => route.pathname),
    host
  })
  if (pathname.startsWith('/h/')) {
    return { init: computerInit }
  }
  return {
    init: createBridgeInitFrame({
      ...fields,
      granted: [...BRIDGE_NATIVE_GRANTS, mockHost.BRIDGE_APP_PAGE_GRANT, mockHost.BRIDGE_APP_VERB],
      route: scenario.initialRoute,
      pageRoutes: [pathname],
      app: appPageFacts(host)
    }),
    computerInit
  }
}

async function runScenario({ scenario, browser, origin, mockHost, artifactsDir }) {
  const { handleRequest, readComputerFrame, resetMockHostState, tagComputerFrame } = mockHost
  resetMockHostState()
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  context.setDefaultTimeout(ACTION_TIMEOUT_MS)
  const page = await context.newPage()
  await page.route(
    (url) => url.origin !== origin,
    (route) => route.abort()
  )

  const pageLog = []
  const rpcLog = []
  page.on('console', (message) => pageLog.push(`[${message.type()}] ${message.text()}`))
  const fault = Promise.withResolvers()
  page.on('pageerror', (error) => fault.reject(error))

  let generation = 0
  const connection = {
    state: 'connected',
    reconnectAttempt: 0,
    lastConnectedAt: 1,
    lastInboundAt: 1,
    generation
  }
  const { init, computerInit } = createInitFrames(scenario, connection, mockHost)

  let lastActivity = Date.now()
  const touch = () => {
    lastActivity = Date.now()
  }

  function post(frame, hostId) {
    touch()
    const json = JSON.stringify({ v: init.v, ...frame })
    return page
      .evaluate(
        (data) => globalThis.orcaBridge.onmessage({ data }),
        hostId ? tagComputerFrame(hostId, json) : json
      )
      .then((value) => {
        touch()
        return value
      })
  }

  const calls = new EventEmitter()
  const subscriptions = new Map()
  const mockSocket = createMockSocket()
  // Intentional capability probes that fall back cleanly when an older desktop returns method_not_found.
  const allowedUnknown = new Set(['rpc.callInParts', ...(scenario.allowedUnknownMethods ?? [])])
  const answerNativeVerb = createNativeVerbAnswers()
  const mockOptions = {
    nativeChat: { enabled: false },
    forkedChats: false,
    ...scenario.mockOptions
  }
  async function settle(quietMs = 300) {
    while (Date.now() - lastActivity < quietMs) {
      await page.waitForTimeout(50)
    }
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    )
  }

  let startedAt = Date.now()
  const logRpc = (line) => rpcLog.push(`+${Date.now() - startedAt}ms ${line}`)

  function answer(frame, hostId) {
    let seq = 0
    touch()
    logRpc(`-> ${frame.type} ${frame.method}`)
    if (frame.type === 'request' && frame.method.startsWith('native.')) {
      const nativeResult = answerNativeVerb(frame)
      if (nativeResult !== undefined) {
        const payload = {
          id: frame.id,
          ok: true,
          result: nativeResult,
          _meta: { runtimeId: 'mock-shell' }
        }
        post({ id: frame.id, type: 'reply', payload }, hostId).then(
          () => calls.emit(frame.method, frame.params),
          () => undefined
        )
        return
      }
    }
    handleRequest(
      frame,
      (response) => {
        if (!response.ok && response.error?.code === 'method_not_found') {
          logRpc(`<- method_not_found ${frame.method}`)
          if (!allowedUnknown.has(frame.method)) {
            fault.reject(
              new Error(
                `Unmocked RPC method "${frame.method}" returned method_not_found in scenario "${scenario.id}"`
              )
            )
            return
          }
        }
        let reply = { type: 'reply', payload: response }
        if (frame.type === 'subscribe') {
          seq += 1
          reply = response.ok
            ? { type: 'event', seq, payload: response.result }
            : {
                type: 'error',
                error: {
                  category: 'rpc',
                  message: response.error.message,
                  isRpcDeliveryUnknown: false
                }
              }
          if (response.ok) {
            subscriptions.set(frame.method, {
              id: frame.id,
              lastPayload: response.result,
              nextSeq: () => {
                seq += 1
                return seq
              }
            })
          }
        }
        // A stream's last events can land after the scenario closes the page.
        post({ id: frame.id, ...reply }, hostId).then(
          () => calls.emit(frame.method, frame.params),
          () => undefined
        )
      },
      mockSocket,
      mockOptions
    )
  }

  await page.exposeBinding('postToMockShell', (_source, json) => {
    const { hostId, frame: body } = readComputerFrame(json) ?? { frame: json }
    const frame = JSON.parse(body)
    if (frame.type === 'ready') {
      return post(hostId ? computerInit : init, hostId)
    }
    if (frame.type === 'request' || frame.type === 'subscribe') {
      answer(frame, hostId)
    } else if (frame.type === 'notify' && frame.name === 'fault') {
      fault.reject(new Error(`${frame.error.category}: ${frame.error.message}`))
    } else if (frame.type === 'notify') {
      calls.emit(`notify.${frame.name}`, frame)
    }
  })
  await page.addInitScript(recordTaps)
  await page.addInitScript((domTerminal) => {
    if (domTerminal) {
      globalThis.__orcaTerminalWebgl = false
    }
    globalThis.orcaBridge = {
      postMessage: (json) => globalThis.postToMockShell(json),
      onmessage: null
    }
  }, scenario.domTerminal)

  const timer = setTimeout(
    () =>
      fault.reject(new Error(`scenario "${scenario.id}" timed out after ${SCENARIO_TIMEOUT_MS}ms`)),
    SCENARIO_TIMEOUT_MS
  )
  startedAt = Date.now()
  try {
    await Promise.race([
      (async () => {
        await page.goto(origin)
        await scenario.run({
          page,
          init,
          post,
          calls,
          subscriptions,
          connection,
          settle,
          nextGeneration: () => {
            generation += 1
            return generation
          }
        })
        await settle()
      })(),
      fault.promise
    ])
    const elapsedMs = Date.now() - startedAt
    console.log(`[check-mobile-web-session] PASS ${scenario.id} (${elapsedMs}ms)`)
  } catch (error) {
    const tapLog = await readTapLog(page, startedAt)
    await saveFailureArtifacts(
      artifactsDir,
      scenario.id,
      page,
      { pageLog, rpcLog, tapLog },
      error
    ).catch(() => undefined)
    console.error(`[check-mobile-web-session] FAIL ${scenario.id}: ${error.message}`)
    if (rpcLog.length > 0) {
      console.error(`  RPCs: ${rpcLog.slice(-20).join(', ')}`)
    }
    console.error(`  Taps:\n    ${tapLog.join('\n    ')}`)
    if (pageLog.length > 0) {
      console.error(pageLog.join('\n'))
    }
    if (error && typeof error === 'object') {
      error.reported = true
    }
    throw error
  } finally {
    clearTimeout(timer)
    mockSocket.close()
    // A stuck page can hang context.close() the same way it hangs browser.close(); cap teardown.
    await Promise.race([
      context.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 5_000).unref())
    ])
  }
}

assertRouteCoverageCompleteness()
const options = parseCliArgs(process.argv.slice(2))
if (options.scrollRttMs !== undefined && options.scenarios) {
  throw new Error('Choose either --measure-scroll or --scenarios')
}

let selectedIds
if (options.scenarios) {
  if (options.scenarios.length === 0) {
    throw new Error('--scenarios must name at least one scenario')
  }
  const known = new Set(MOBILE_WEB_SESSION_SCENARIOS.map((s) => s.id))
  const unknown = options.scenarios.filter((id) => !known.has(id))
  if (unknown.length > 0) {
    throw new Error(`Unknown mobile web scenario(s): ${unknown.join(', ')}`)
  }
  selectedIds = options.scenarios
  console.log(
    `[check-mobile-web-session] Selected scenarios via --scenarios: ${selectedIds.join(', ')}`
  )
} else {
  selectedIds = MOBILE_WEB_SESSION_SCENARIOS.map((s) => s.id)
}

const scenariosToRun =
  options.scrollRttMs === undefined
    ? MOBILE_WEB_SESSION_SCENARIOS.filter((s) => selectedIds.includes(s.id))
    : (await import('./mobile-web-scroll-benchmark.mjs')).scrollBenchmarks(options.scrollRttMs)
const mockHostUrl = await buildMockHostUrl()
const { origin } = await servePage(options.bundleDir ?? join(projectDir, 'out', 'mobile-web'))
const browser = await launchBrowser(options.browser, options.executablePath)

const suiteStartedAt = Date.now()
const pending = scenariosToRun.values()
const concurrency =
  process.env.CI === 'true' && options.scrollRttMs === undefined
    ? Math.min(2, scenariosToRun.length)
    : 1
const failedIds = []

async function runScenarios(worker) {
  // Separate module instances keep one worker's reset from clearing the other's RPC state.
  const mockHost = await import(`${mockHostUrl}#${worker}`)
  for (const scenario of pending) {
    try {
      await runScenario({
        scenario,
        browser,
        origin,
        mockHost: scenario.wrapHost?.(mockHost) ?? mockHost,
        artifactsDir: options.artifactsDir
      })
    } catch (error) {
      failedIds.push(scenario.id)
      throw error
    }
  }
}

async function reportReproduction() {
  if (!failedIds.length || !failedIds.every((id) => /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id))) {
    return
  }
  const bundle = options.bundleDir && resolve(options.bundleDir)
  const executable = options.executablePath && resolve(options.executablePath)
  // Keep each command on one line. PowerShell also treats smart quotes as delimiters.
  if (
    [bundle, executable].some((path) => path && /[\p{Cc}\p{Zl}\p{Zp}\u2018-\u201b]/u.test(path))
  ) {
    return
  }
  const windows = process.platform === 'win32'
  const quote = (path) => `'${path.replaceAll("'", windows ? "''" : "'\\''")}'`
  const check = [
    'node config/scripts/mobile-web-app/session/check-mobile-web-session.mjs',
    bundle && quote(bundle),
    `--browser ${options.browser}`,
    executable && `--executable-path ${quote(executable)}`
  ]
    .filter(Boolean)
    .join(' ')
  // Local runs stop at the first failure. Make each scenario independently runnable.
  const reruns =
    options.scrollRttMs === undefined
      ? failedIds.sort().map((id) => `${check} --scenarios ${id}`)
      : [`${check} --measure-scroll ${options.scrollRttMs}`]
  if (!bundle) {
    reruns.unshift('node config/scripts/build/mobile-web-app/build-mobile-web-app-bundle.mjs')
  }
  const commands = reruns.join('\n')
  const shell = windows ? 'PowerShell' : 'Bash'
  console.error(
    `Reproduce the failed mobile scenarios from the repository root in ${shell}\n${commands}`
  )
  if (process.env.GITHUB_STEP_SUMMARY) {
    const summary = [
      '### Reproduce failed mobile web scenarios',
      '',
      'Install root and mobile dependencies. Run each scenario separately from the repository root.',
      executable
        ? ''
        : `If needed, install the browser with \`pnpm exec playwright install ${options.browser}\`.`,
      '',
      windows ? '```powershell' : '```bash',
      commands,
      '```',
      ''
    ].join('\n')
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary).catch((error) => {
      console.warn(`Could not write mobile scenario summary: ${error.message}`)
    })
  }
}

try {
  const results = await Promise.allSettled(
    Array.from({ length: concurrency }, (_, index) => runScenarios(index))
  )
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    await reportReproduction()
    throw failed.reason
  }
  const totalSec = ((Date.now() - suiteStartedAt) / 1000).toFixed(1)
  console.log(
    `[check-mobile-web-session] OK — ${scenariosToRun.length} scenario(s) passed in ${totalSec}s`
  )
} catch (error) {
  if (!error?.reported) {
    console.error(`[check-mobile-web-session] ${error?.stack ?? error}`)
  }
  process.exitCode = 1
}
// Kills the browser too, where browser.close() can wait on a stuck page.
process.exit()

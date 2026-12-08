// Opens a workspace in the built phone page (WebKit, mock host) and fails if the session faults or stops painting.
// Only the built page runs React Compiler's output, so source tests cannot see what it breaks.
import { EventEmitter, once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import * as esbuild from 'esbuild'
import { webkit } from 'playwright-core'
import {
  contentTypeForExtension,
  MOBILE_WEB_BUNDLE_ENTRYPOINT,
  mobileWebBundleBrotliPath
} from '../../build/mobile-web-app/mobile-web-bundle-manifest.mjs'
import { MOBILE_WEB_PAGE_ROUTES } from '../../build/mobile-web-app/mobile-web-page-routes.mjs'

const projectDir = fileURLToPath(new URL('../../../..', import.meta.url))
const bundleDir = process.argv[2] ?? join(projectDir, 'out', 'mobile-web')

async function loadMockHost() {
  const { outputFiles } = await esbuild.build({
    stdin: {
      contents: `
        export { handleRequest } from './mobile/scripts/mock-server-rpc-handlers'
        export {
          BRIDGE_NATIVE_GRANTS,
          createBridgeInitFrame
        } from './mobile/src/mobile-web-shell/bridge/protocol/bridge-init-frame'
      `,
      resolveDir: projectDir
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'warning'
  })
  const source = Buffer.from(outputFiles[0].contents).toString('base64')
  return import(`data:text/javascript;base64,${source}`)
}

async function servePage() {
  const manifest = JSON.parse(await readFile(join(bundleDir, 'manifest.json'), 'utf8'))
  const assets = new Map(manifest.assets.map((asset) => [`/${asset.path}`, asset]))
  const server = createServer(async (request, response) => {
    const asset = assets.get(request.url === '/' ? `/${MOBILE_WEB_BUNDLE_ENTRYPOINT}` : request.url)
    if (!asset) {
      response.writeHead(404).end()
      return
    }
    // Shipped scripts keep only their .br copy, which WebKit does not decode over plain http.
    const bytes =
      asset.brotliByteLength === undefined
        ? await readFile(join(bundleDir, asset.path))
        : brotliDecompressSync(
            await readFile(join(bundleDir, mobileWebBundleBrotliPath(asset.path)))
          )
    const contentType = contentTypeForExtension(extname(asset.path).slice(1))
    response.writeHead(200, { 'content-type': contentType }).end(bytes)
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  return `http://127.0.0.1:${String(server.address().port)}`
}

const { BRIDGE_NATIVE_GRANTS, createBridgeInitFrame, handleRequest } = await loadMockHost()
const origin = await servePage()
const browser = await webkit.launch()
const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
await page.route(
  (url) => url.origin !== origin,
  (route) => route.abort()
)

const pageLog = []
page.on('console', (message) => pageLog.push(message.text()))
const fault = Promise.withResolvers()
page.on('pageerror', (error) => fault.reject(error))

const connection = {
  state: 'connected',
  reconnectAttempt: 0,
  lastConnectedAt: 1,
  lastInboundAt: 1,
  generation: 0
}
const init = createBridgeInitFrame({
  sessionId: 'mock-session',
  buildId: 'mock-build',
  connection,
  route: { pathname: '/h/mock-host' },
  pageRoutes: MOBILE_WEB_PAGE_ROUTES.map((route) => route.pathname),
  granted: BRIDGE_NATIVE_GRANTS,
  host: { id: 'mock-host', name: 'Mock Mac', endpoint: 'ws://mock-host', lastConnected: 1 },
  storage: {},
  uiLocale: 'en',
  ownsHostArea: true
})

function post(frame) {
  return page.evaluate(
    (data) => globalThis.orcaBridge.onmessage({ data }),
    JSON.stringify({ v: init.v, ...frame })
  )
}

const calls = new EventEmitter()
const mockSocket = { OPEN: 1, readyState: 1 }
let tabs = null

function answer(frame) {
  let seq = 0
  handleRequest(
    frame,
    (response) => {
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
        if (frame.method === 'session.tabs.subscribe') {
          tabs = { id: frame.id, seq, snapshot: response.result }
        }
      }
      // A stream's last events can land after the check has closed the page.
      post({ id: frame.id, ...reply }).catch(() => undefined)
    },
    mockSocket
  )
  calls.emit(frame.method)
}

await page.exposeBinding('postToMockShell', (_source, json) => {
  const frame = JSON.parse(json)
  if (frame.type === 'ready') {
    return post(init)
  }
  if (frame.type === 'request' || frame.type === 'subscribe') {
    answer(frame)
  } else if (frame.type === 'notify' && frame.name === 'fault') {
    fault.reject(new Error(`${frame.error.category}: ${frame.error.message}`))
  }
})
await page.addInitScript(() => {
  globalThis.orcaBridge = {
    postMessage: (json) => globalThis.postToMockShell(json),
    onmessage: null
  }
})

async function openWorkspaceAndRerender() {
  const readyKey = page.getByRole('button', { name: 'Escape', disabled: false })
  await page.goto(origin)
  await page.getByText('manta-1', { exact: true }).click()
  await readyKey.waitFor()

  await post({
    type: 'event',
    id: tabs.id,
    seq: tabs.seq + 1,
    payload: {
      ...tabs.snapshot,
      snapshotVersion: tabs.snapshot.snapshotVersion + 1,
      tabs: tabs.snapshot.tabs.map((tab) => ({ ...tab, title: 'renamed-tab' }))
    }
  })
  await page.getByRole('button', { name: 'renamed-tab' }).waitFor()

  await post({
    type: 'state',
    connection: { ...connection, state: 'reconnecting', reconnectAttempt: 1 }
  })
  await page.getByRole('button', { name: 'Escape', disabled: true }).waitFor()

  const terminalResubscribed = once(calls, 'terminal.subscribe')
  await post({ type: 'state', connection: { ...connection, generation: 1 } })
  await terminalResubscribed
  await readyKey.waitFor()
}

// A page stuck in a loop answers no Playwright call, and those have no timeout of their own.
setTimeout(() => fault.reject(new Error('timed out')), 60_000)
try {
  await Promise.race([openWorkspaceAndRerender(), fault.promise])
  console.log('[check-mobile-web-session] OK')
} catch (error) {
  console.error(`[check-mobile-web-session] the session page failed: ${error.message}`)
  console.error(pageLog.join('\n'))
  process.exitCode = 1
}
// Kills the browser too, where browser.close() can wait on a stuck page.
process.exit()

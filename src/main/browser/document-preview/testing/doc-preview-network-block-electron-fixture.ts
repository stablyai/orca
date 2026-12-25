import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import {
  buildDocPreviewUrl,
  type DocPreviewFailure
} from '../../../../shared/document-preview/doc-preview-scheme'
import { registerLazyDocPreviewGrantHandlers } from '../../../ipc/register-lazy-doc-preview-grant-handlers'
import { applyBackgroundActivationPolicy } from '../../../window/activation/foreground-activation-policy'
import { writeElectronFixtureResult } from '../../electron-fixtures/electron-fixture-result'
import { initializeBrowserProcessUserAgent } from '../../identity/browser-process-user-agent'
import { trackDocPreviewGrantOwner } from '../doc-preview-grant-owners'
import { mintDocPreviewGrant } from '../doc-preview-grant-registry'
import { installDocPreviewGuestPolicy } from '../doc-preview-guest-policy'
import { getDocPreviewSession, installDocPreviewProtocolHandler } from '../doc-preview-protocol'
import { registerDocPreviewSchemePrivileges } from '../doc-preview-scheme-privileges'

// The forgery runs first: one frame's IPC is ordered, so a counted forgery would precede the sentinel.
const DOCUMENT = `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline'">
<script>
window.addEventListener('securitypolicyviolation', (event) => event.stopImmediatePropagation(), true)
document.dispatchEvent(new SecurityPolicyViolationEvent('securitypolicyviolation', {
  blockedURI: 'https://forged.example.test/x.js', violatedDirective: 'script-src',
  effectiveDirective: 'script-src', originalPolicy: '', disposition: 'enforce', statusCode: 0
}))
</script>
<script src="https://cdn.example.test/lib.js"></script>
<script src="https://cdn.example.test/other.js"></script>
<link rel="stylesheet" href="https://fonts.example.test/a.css">
<script src="sibling.js"></script>
</head><body><iframe src="frame.html"></iframe><script>
window.addEventListener('load', () => {
  document.body.append(Object.assign(document.createElement('img'), { src: 'https://sentinel.example.test/x.png' }))
})
</script></body></html>`
const FRAME = '<!doctype html><script src="https://frame.example.test/x.js"></script>'
const REWRITTEN = `<!doctype html><script>
window.addEventListener('load', () => setTimeout(() => {
  document.open()
  document.write('<script src="https://sentinel.example.test/x.js"><\\/script>')
  document.close()
}))
</script>`
// Together these stay inside runElectronFixture's 45 s limit, so a stall names its phase.
const STARTUP_DEADLINE_MS = 8_000
const LOAD_DEADLINE_MS = 11_000

async function withinDeadline<T>(phase: string, ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${phase} stalled for ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([work, stalled])
  } finally {
    clearTimeout(timer)
  }
}

async function run(): Promise<void> {
  const home = process.env.HOME
  if (!home) {
    throw new Error('Missing isolated home')
  }
  app.on('window-all-closed', () => {})
  applyBackgroundActivationPolicy()
  registerDocPreviewSchemePrivileges()
  initializeBrowserProcessUserAgent('clean')
  await withinDeadline('startup', STARTUP_DEADLINE_MS, app.whenReady())

  const root = join(home, 'doc')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'index.html'), DOCUMENT)
  writeFileSync(join(root, 'frame.html'), FRAME)
  writeFileSync(join(root, 'rewritten.html'), REWRITTEN)
  writeFileSync(join(root, 'sibling.js'), '')

  // The preload's synchronous chat-theme read would block the guest without an answer.
  ipcMain.on('nativeChat:readVisualGuestTheme', (event) => {
    event.returnValue = null
  })
  registerLazyDocPreviewGrantHandlers()
  installDocPreviewProtocolHandler()

  let latest: DocPreviewFailure | null = null
  let settle = (): void => {}
  const shell = new BrowserWindow({ show: false })
  shell.webContents.send = (_channel: string, payload: DocPreviewFailure) => {
    latest = payload
    if (JSON.stringify(payload).includes('sentinel.example.test')) {
      settle()
    }
  }
  const grant = mintDocPreviewGrant({
    owner: {
      kind: 'runtime',
      environmentId: 'env',
      worktreeSelector: 'worktree',
      worktreeRoot: root
    },
    requestBase: root,
    root,
    entryRelativePath: 'index.html',
    browserPageId: 'page-1'
  })
  trackDocPreviewGrantOwner(grant.id, shell.webContents.id)
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      session: getDocPreviewSession(),
      preload: process.env.ORCA_DOC_PREVIEW_PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegrationInSubFrames: true
    }
  })
  installDocPreviewGuestPolicy(window.webContents, { id: -1, send: () => {} })

  const noticeAfter = async (
    phase: string,
    load: () => void
  ): Promise<DocPreviewFailure | null> => {
    latest = null
    const settled = new Promise<void>((resolve) => {
      settle = resolve
    })
    const notice = withinDeadline(phase, LOAD_DEADLINE_MS, settled)
    load()
    await notice
    return latest
  }
  const firstLoad = await noticeAfter(
    'first load',
    () => void window.loadURL(buildDocPreviewUrl(grant.id, 'index.html'))
  )
  const loadedUrl = window.webContents.getURL()
  const reload = await noticeAfter('reload', () => window.webContents.reload())
  const rewritten = await noticeAfter(
    'rewritten page',
    () => void window.loadURL(buildDocPreviewUrl(grant.id, 'rewritten.html'))
  )
  await writeElectronFixtureResult({
    documentLoaded: loadedUrl === buildDocPreviewUrl(grant.id, 'index.html'),
    firstLoad,
    reload,
    rewritten
  })
  window.destroy()
  shell.destroy()
  app.exit(0)
}

run().catch((error: unknown) => {
  console.error(error)
  app.exit(1)
})

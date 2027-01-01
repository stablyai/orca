export type TerminalWebglAutoDecision = {
  allowWebgl: boolean
  reason:
    | 'non-linux'
    | 'linux-wayland'
    | 'linux-hardware-renderer'
    | 'linux-webgl2-unavailable'
    | 'linux-renderer-unavailable'
    | 'linux-software-renderer'
    | 'windows-hardware-renderer'
    | 'windows-webgl2-unavailable'
    | 'windows-software-renderer'
  renderer: string | null
  vendor: string | null
}

let cachedDecision: TerminalWebglAutoDecision | null = null
let cachedDecisionAt = 0
let lastWindowsLossInvalidationAt = Number.NEGATIVE_INFINITY
let pendingWindowsRevalidateAt = 0
let liveWebglContexts = 0
let watchingWindowsScreen = false
let windowsDecisionStale = false

const WINDOWS_LOSS_REVALIDATE_COOLDOWN_MS = 5_000
const WINDOWS_DECISION_TTL_MS = 30_000

const LINUX_SOFTWARE_RENDERER_PATTERN =
  /\b(swiftshader|llvmpipe|softpipe|software rasterizer|software adapter|basic render|virgl|svga3d)\b/i

const WINDOWS_SOFTWARE_RENDERER_PATTERN =
  /\b(microsoft basic render|microsoft remote display|remote display adapter|swiftshader|warp|software rasterizer|software adapter|llvmpipe|softpipe|hyper-v video|rdpdd|rdpencdd|rdprefmp)\b/i

export function updateLiveTerminalWebglContextCount(delta: 1 | -1): void {
  liveWebglContexts += delta
}

export function observeWindowsWebglContextLost(
  canvas: EventTarget,
  isCurrentAddon: () => boolean
): void {
  if (isWindowsRendererHost()) {
    canvas.addEventListener('webglcontextlost', () => {
      if (isCurrentAddon() && cachedDecision?.allowWebgl) {
        windowsDecisionStale = true
      }
    })
  }
}

export function resetTerminalWebglAutoDecision(): void {
  cachedDecision = null
  cachedDecisionAt = 0
  lastWindowsLossInvalidationAt = Number.NEGATIVE_INFINITY
  pendingWindowsRevalidateAt = 0
}

/** Renderer-wide throttled invalidation so Windows RDP/GPU switches re-evaluate without loss storms. */
export function noteWindowsWebglContextLoss(now = Date.now()): void {
  if (!isWindowsRendererHost()) {
    return
  }
  if (now - lastWindowsLossInvalidationAt < WINDOWS_LOSS_REVALIDATE_COOLDOWN_MS) {
    if (cachedDecision !== null && pendingWindowsRevalidateAt === 0) {
      pendingWindowsRevalidateAt =
        lastWindowsLossInvalidationAt + WINDOWS_LOSS_REVALIDATE_COOLDOWN_MS
    }
    return
  }
  lastWindowsLossInvalidationAt = now
  pendingWindowsRevalidateAt = 0
  cachedDecision = null
  cachedDecisionAt = 0
}

export function isLinuxRendererHost(
  platform: string = typeof navigator === 'undefined' ? '' : navigator.platform,
  userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent
): boolean {
  if (userAgent.startsWith('Node.js/')) {
    return false
  }
  return platform.includes('Linux') || userAgent.includes('Linux')
}

export function isWindowsRendererHost(
  platform: string = typeof navigator === 'undefined' ? '' : navigator.platform,
  userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent
): boolean {
  if (userAgent.startsWith('Node.js/')) {
    return false
  }
  return /^Win/i.test(platform) || /\bWindows\b/i.test(userAgent)
}

function readRendererDisplayServer(): 'wayland' | 'x11' | null {
  try {
    return window.api.platform.get().displayServer
  } catch {
    return null
  }
}

type WebglRendererProbeInfo = Pick<TerminalWebglAutoDecision, 'renderer' | 'vendor'> & {
  hasWebgl2: boolean
  hasRendererInfo: boolean
  hasMajorPerformanceCaveat: boolean
}

function readContextDebugInfo(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext
): Pick<WebglRendererProbeInfo, 'hasRendererInfo' | 'renderer' | 'vendor'> {
  try {
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info')
    if (!debugInfo) {
      return { hasRendererInfo: false, renderer: null, vendor: null }
    }
    const renderer = String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? '')
    const vendor = String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) ?? '')
    return {
      hasRendererInfo: renderer.length > 0 || vendor.length > 0,
      renderer: renderer || null,
      vendor: vendor || null
    }
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.width = 0
    canvas.height = 0
  }
}

function readWebglRendererInfo(options?: {
  checkMajorPerformanceCaveat?: boolean
}): WebglRendererProbeInfo {
  if (typeof document === 'undefined') {
    return {
      hasWebgl2: false,
      hasRendererInfo: false,
      hasMajorPerformanceCaveat: false,
      renderer: null,
      vendor: null
    }
  }

  try {
    if (options?.checkMajorPerformanceCaveat) {
      const strictCanvas = document.createElement('canvas')
      const strictGl = strictCanvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true })
      if (strictGl) {
        return {
          hasWebgl2: true,
          hasMajorPerformanceCaveat: false,
          ...readContextDebugInfo(strictCanvas, strictGl)
        }
      }
      const fallbackCanvas = document.createElement('canvas')
      const fallbackGl = fallbackCanvas.getContext('webgl2')
      if (!fallbackGl) {
        return {
          hasWebgl2: false,
          hasRendererInfo: false,
          hasMajorPerformanceCaveat: false,
          renderer: null,
          vendor: null
        }
      }
      return {
        hasWebgl2: true,
        hasMajorPerformanceCaveat: true,
        ...readContextDebugInfo(fallbackCanvas, fallbackGl)
      }
    }

    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2')
    if (!gl) {
      return {
        hasWebgl2: false,
        hasRendererInfo: false,
        hasMajorPerformanceCaveat: false,
        renderer: null,
        vendor: null
      }
    }
    return {
      hasWebgl2: true,
      hasMajorPerformanceCaveat: false,
      ...readContextDebugInfo(canvas, gl)
    }
  } catch {
    return {
      hasWebgl2: false,
      hasRendererInfo: false,
      hasMajorPerformanceCaveat: false,
      renderer: null,
      vendor: null
    }
  }
}

function resolveWindowsWebglAutoDecision(): TerminalWebglAutoDecision {
  const rendererInfo = readWebglRendererInfo({ checkMajorPerformanceCaveat: true })
  if (!rendererInfo.hasWebgl2) {
    return {
      allowWebgl: false,
      reason: 'windows-webgl2-unavailable',
      renderer: rendererInfo.renderer,
      vendor: rendererInfo.vendor
    }
  }
  const identity = `${rendererInfo.vendor ?? ''} ${rendererInfo.renderer ?? ''}`
  if (
    rendererInfo.hasMajorPerformanceCaveat ||
    (rendererInfo.hasRendererInfo && WINDOWS_SOFTWARE_RENDERER_PATTERN.test(identity))
  ) {
    return {
      allowWebgl: false,
      reason: 'windows-software-renderer',
      renderer: rendererInfo.renderer,
      vendor: rendererInfo.vendor
    }
  }
  return {
    allowWebgl: true,
    reason: 'windows-hardware-renderer',
    renderer: rendererInfo.renderer,
    vendor: rendererInfo.vendor
  }
}

export function getTerminalWebglAutoDecision(now = Date.now()): TerminalWebglAutoDecision {
  if (cachedDecision) {
    const windowsHost = isWindowsRendererHost()
    const pendingWindowsRevalidate =
      windowsHost && pendingWindowsRevalidateAt > 0 && now >= pendingWindowsRevalidateAt
    const expiredWindowsDecision =
      windowsHost &&
      (windowsDecisionStale ||
        ((!cachedDecision.allowWebgl || liveWebglContexts === 0) &&
          now - cachedDecisionAt >= WINDOWS_DECISION_TTL_MS))
    if (!pendingWindowsRevalidate && !expiredWindowsDecision) {
      return cachedDecision
    }
    if (pendingWindowsRevalidate) {
      lastWindowsLossInvalidationAt = now
      pendingWindowsRevalidateAt = 0
    }
    cachedDecision = null
  }

  if (isWindowsRendererHost()) {
    if (
      !watchingWindowsScreen &&
      typeof window !== 'undefined' &&
      window.screen instanceof EventTarget
    ) {
      const screen = window.screen
      const displayKey = (): string =>
        `${screen.width}:${screen.height}:${screen.colorDepth}:${String('isExtended' in screen && screen.isExtended)}`
      let lastDisplayKey = displayKey()
      screen.addEventListener('change', () => {
        const key = displayKey()
        if (key !== lastDisplayKey) {
          lastDisplayKey = key
          windowsDecisionStale = true
        }
      })
      watchingWindowsScreen = true
    }
    windowsDecisionStale = false
    cachedDecision = resolveWindowsWebglAutoDecision()
    cachedDecisionAt = now
    return cachedDecision
  }

  if (!isLinuxRendererHost()) {
    cachedDecision = {
      allowWebgl: true,
      reason: 'non-linux',
      renderer: null,
      vendor: null
    }
    cachedDecisionAt = now
    return cachedDecision
  }

  if (readRendererDisplayServer() === 'wayland') {
    // Linux Wayland context creation can wedge input before xterm emits recoverable context loss (#5319).
    cachedDecision = {
      allowWebgl: false,
      reason: 'linux-wayland',
      renderer: null,
      vendor: null
    }
    return cachedDecision
  }

  const rendererInfo = readWebglRendererInfo()
  if (!rendererInfo.hasWebgl2) {
    cachedDecision = {
      allowWebgl: false,
      reason: 'linux-webgl2-unavailable',
      renderer: rendererInfo.renderer,
      vendor: rendererInfo.vendor
    }
    return cachedDecision
  }

  if (!rendererInfo.hasRendererInfo) {
    // Corrupted Linux glyphs can coexist with live WebGL; record renderer identity to distinguish hardware/software GL.
    cachedDecision = {
      allowWebgl: false,
      reason: 'linux-renderer-unavailable',
      renderer: rendererInfo.renderer,
      vendor: rendererInfo.vendor
    }
    return cachedDecision
  }

  const identity = `${rendererInfo.vendor ?? ''} ${rendererInfo.renderer ?? ''}`
  if (LINUX_SOFTWARE_RENDERER_PATTERN.test(identity)) {
    cachedDecision = {
      allowWebgl: false,
      reason: 'linux-software-renderer',
      renderer: rendererInfo.renderer,
      vendor: rendererInfo.vendor
    }
    return cachedDecision
  }

  cachedDecision = {
    allowWebgl: true,
    reason: 'linux-hardware-renderer',
    renderer: rendererInfo.renderer,
    vendor: rendererInfo.vendor
  }
  return cachedDecision
}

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

const SOFTWARE_RENDERER_PATTERN =
  /\b(swiftshader|llvmpipe|softpipe|lavapipe|software rasterizer|software adapter|basic render|remote display|microsoft warp|d3d11 warp|virgl|svga3d)\b/i

export function resetTerminalWebglAutoDecision(): void {
  cachedDecision = null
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
  return platform.includes('Win') || userAgent.includes('Windows')
}

function readRendererDisplayServer(): 'wayland' | 'x11' | null {
  try {
    return window.api.platform.get().displayServer
  } catch {
    return null
  }
}

type WebglRendererInfo = Pick<TerminalWebglAutoDecision, 'renderer' | 'vendor'> & {
  hasWebgl2: boolean
  hasRendererInfo: boolean
  majorPerformanceCaveat: boolean
}

function inspectWebgl2Context(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  majorPerformanceCaveat: boolean
): WebglRendererInfo {
  try {
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info')
    if (!debugInfo) {
      return {
        hasWebgl2: true,
        hasRendererInfo: false,
        majorPerformanceCaveat,
        renderer: null,
        vendor: null
      }
    }
    const renderer = String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? '')
    const vendor = String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) ?? '')
    return {
      hasWebgl2: true,
      hasRendererInfo: renderer.length > 0 || vendor.length > 0,
      majorPerformanceCaveat,
      renderer: renderer || null,
      vendor: vendor || null
    }
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    canvas.width = 0
    canvas.height = 0
  }
}

function readWebglRendererInfo(options?: { checkPerformanceCaveat?: boolean }): WebglRendererInfo {
  if (typeof document === 'undefined') {
    return {
      hasWebgl2: false,
      hasRendererInfo: false,
      majorPerformanceCaveat: false,
      renderer: null,
      vendor: null
    }
  }

  try {
    const canvas = document.createElement('canvas')
    if (options?.checkPerformanceCaveat) {
      const hardwareGl = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true })
      if (hardwareGl) {
        return inspectWebgl2Context(canvas, hardwareGl, false)
      }
      // Re-probe without the caveat flag only when hardware WebGL2 was refused, to distinguish software WebGL from no WebGL2.
      const fallbackCanvas = document.createElement('canvas')
      const fallbackGl = fallbackCanvas.getContext('webgl2')
      if (fallbackGl) {
        return inspectWebgl2Context(fallbackCanvas, fallbackGl, true)
      }
      return {
        hasWebgl2: false,
        hasRendererInfo: false,
        majorPerformanceCaveat: false,
        renderer: null,
        vendor: null
      }
    }
    const gl = canvas.getContext('webgl2')
    if (!gl) {
      return {
        hasWebgl2: false,
        hasRendererInfo: false,
        majorPerformanceCaveat: false,
        renderer: null,
        vendor: null
      }
    }
    return inspectWebgl2Context(canvas, gl, false)
  } catch {
    return {
      hasWebgl2: false,
      hasRendererInfo: false,
      majorPerformanceCaveat: false,
      renderer: null,
      vendor: null
    }
  }
}

export function getTerminalWebglAutoDecision(): TerminalWebglAutoDecision {
  if (cachedDecision) {
    return cachedDecision
  }

  if (isWindowsRendererHost()) {
    // Windows RDP / software renderers (Basic Render Driver, Remote Display Adapter, D3D11 WARP) stall under WebGL (#23316).
    const rendererInfo = readWebglRendererInfo({ checkPerformanceCaveat: true })
    if (!rendererInfo.hasWebgl2) {
      cachedDecision = {
        allowWebgl: false,
        reason: 'windows-webgl2-unavailable',
        renderer: rendererInfo.renderer,
        vendor: rendererInfo.vendor
      }
      return cachedDecision
    }
    const identity = `${rendererInfo.vendor ?? ''} ${rendererInfo.renderer ?? ''}`
    if (rendererInfo.majorPerformanceCaveat || SOFTWARE_RENDERER_PATTERN.test(identity)) {
      cachedDecision = {
        allowWebgl: false,
        reason: 'windows-software-renderer',
        renderer: rendererInfo.renderer,
        vendor: rendererInfo.vendor
      }
      return cachedDecision
    }
    cachedDecision = {
      allowWebgl: true,
      reason: 'windows-hardware-renderer',
      renderer: rendererInfo.renderer,
      vendor: rendererInfo.vendor
    }
    return cachedDecision
  }

  if (!isLinuxRendererHost()) {
    cachedDecision = {
      allowWebgl: true,
      reason: 'non-linux',
      renderer: null,
      vendor: null
    }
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
  if (SOFTWARE_RENDERER_PATTERN.test(identity)) {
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

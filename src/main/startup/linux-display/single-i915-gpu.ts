import { readdirSync, readlinkSync } from 'node:fs'
import { basename } from 'node:path'

// GPU switches must be set before app readiness. Keep the workaround on hybrid or unknown systems.
export function hasSingleI915Gpu(): boolean {
  try {
    const nodes = readdirSync('/sys/class/drm')
    const renderers = nodes.filter((node) => /^renderD\d+$/.test(node))
    if (renderers.length !== 1 || nodes.filter((node) => /^card\d+$/.test(node)).length !== 1) {
      return false
    }
    return basename(readlinkSync(`/sys/class/drm/${renderers[0]}/device/driver`)) === 'i915'
  } catch {
    return false
  }
}

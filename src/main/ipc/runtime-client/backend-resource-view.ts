import { getAppEnvironment, type DesktopMetrics } from '#shared/app-lifecycle/app-environment'
import { BrowserWindow, type WebContents } from 'electron'
import { isResourceWindowVisible } from '../../window/visibility/resource-view-admission'

export function admitResourceView(sender: WebContents, admission: unknown): BrowserWindow | null {
  if (
    typeof admission !== 'object' ||
    admission === null ||
    !('resourceManagerView' in admission) ||
    admission.resourceManagerView !== true
  ) {
    return null
  }
  const window = BrowserWindow.fromWebContents(sender)
  if (!isResourceWindowVisible(window)) {
    throw new Error('view_not_visible')
  }
  return window
}

export function readDesktopMetrics(): DesktopMetrics {
  const env = getAppEnvironment()
  return {
    mainPid: process.pid,
    metrics: env.getAppMetrics().map(({ pid, type, cpu }) => ({
      pid,
      type,
      cpu: { percentCPUUsage: cpu?.percentCPUUsage ?? 0 }
    })),
    browserPids: [...(env.getBrowserRendererPids?.() ?? [])]
  }
}

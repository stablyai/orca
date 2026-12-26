import { app, session, webContents } from 'electron'
import type {
  AppEnvironment,
  AppPathName,
  AppProcessMetric
} from '../../shared/app-lifecycle/app-environment'
import { collectBrowserRendererPids } from '../memory/browser-renderer-pids'

type BrowserSessionClassifier = (candidate: Electron.Session) => boolean

const EMPTY_PIDS: ReadonlySet<number> = new Set()
let browserSessionClassifier: BrowserSessionClassifier | null = null

/** Registered once browser sessions have initialized, keeping preflight startup browser-free. */
export function setBrowserSessionClassifier(classifier: BrowserSessionClassifier | null): void {
  browserSessionClassifier = classifier
}

export class ElectronAppEnvironment implements AppEnvironment {
  getPath(name: AppPathName): string {
    return app.getPath(name)
  }

  getAppPath(): string {
    return app.getAppPath()
  }

  getVersion(): string {
    return app.getVersion()
  }

  isPackaged(): boolean {
    return app.isPackaged
  }

  onWillQuit(handler: () => void): void {
    app.on('will-quit', handler)
  }

  exit(code = 0): void {
    app.exit(code)
  }

  getAppMetrics(): AppProcessMetric[] {
    // Electron's ProcessMetric is structurally compatible with the loose mirror
    // (pid plus optional cpu/memory); the nominal types differ, hence the cast.
    return app.getAppMetrics() as unknown as AppProcessMetric[]
  }

  getBrowserRendererPids(): ReadonlySet<number> {
    const classify = browserSessionClassifier
    if (!classify) {
      return EMPTY_PIDS
    }
    return collectBrowserRendererPids(
      webContents.getAllWebContents(),
      (candidate) => candidate !== session.defaultSession && classify(candidate)
    )
  }

  getPreferredSystemLanguages(): readonly string[] {
    return app.getPreferredSystemLanguages()
  }

  isAppReady(): boolean {
    return app.isReady()
  }
}

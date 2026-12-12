import type { InstalledBrowser } from '../../../shared/browser/installed-browsers/installed-browser'

export type LaunchableInstalledBrowser = InstalledBrowser & {
  program: string
  argsFor: (url: string) => string[]
}

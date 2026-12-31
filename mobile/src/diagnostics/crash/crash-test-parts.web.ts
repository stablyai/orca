import { askApp } from '../../mobile-web-shell/bridge/app-page/page-app-settings'

// A repeat on one build is asked about once, so each test crash is its own.
export const crashTestRun = (): string => Math.random().toString(36).slice(2, 6)

const crash = (part: 'app' | 'native'): void => {
  void askApp({ action: 'crash-test', part }).catch(() => {})
}
export const crashNativeCode: (() => void) | null = () => crash('native')
export const crashApp = (): void => crash('app')

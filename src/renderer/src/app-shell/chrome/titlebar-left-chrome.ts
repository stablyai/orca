export type LeftTitlebarChromeLayoutInput = {
  workspaceChromeActive: boolean
  stackedSidebarOpen: boolean
  creationLayoutActive: boolean
  sidebarOpen: boolean
}

export type LeftTitlebarChromeLayout = {
  shouldMount: boolean
  isFloating: boolean
}

/** Keep the top header row on the shell frame under the floating header, but never for an auto-hidden rail. */
export function shouldKeepHeaderRowOnFrame(input: {
  appRailVisible: boolean
  appRailWidth: number
  isFloating: boolean
}): boolean {
  return input.isFloating && (input.appRailWidth > 0 || !input.appRailVisible)
}

export function resolveLeftTitlebarChromeLayout({
  workspaceChromeActive,
  stackedSidebarOpen,
  creationLayoutActive,
  sidebarOpen
}: LeftTitlebarChromeLayoutInput): LeftTitlebarChromeLayout {
  const shouldMount = workspaceChromeActive || stackedSidebarOpen || creationLayoutActive
  return {
    shouldMount,
    isFloating: shouldMount && !sidebarOpen && !stackedSidebarOpen
  }
}

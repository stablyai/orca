/** What a new workspace's session says about its creation: the host's words, and whether setup needs a newer host. */
export type MobileSessionCreateWarning = { text: string; setupUpdate: boolean }

export type MobileSessionCreateWarningState = {
  source: MobileSessionCreateWarning
  visible: MobileSessionCreateWarning
}

const NO_WARNING: MobileSessionCreateWarning = { text: '', setupUpdate: false }

export function createMobileSessionCreateWarningState(
  source: MobileSessionCreateWarning
): MobileSessionCreateWarningState {
  return { source, visible: source }
}

export function reconcileMobileSessionCreateWarningState(
  current: MobileSessionCreateWarningState,
  source: MobileSessionCreateWarning
): MobileSessionCreateWarningState {
  if (current.source.text === source.text && current.source.setupUpdate === source.setupUpdate) {
    return current
  }
  return createMobileSessionCreateWarningState(source)
}

/** Dismisses the warning's words or its update notice; each has its own ×. */
export function dismissMobileSessionCreateWarningState(
  current: MobileSessionCreateWarningState,
  part: keyof MobileSessionCreateWarning
): MobileSessionCreateWarningState {
  if (!current.visible[part]) {
    return current
  }
  return { ...current, visible: { ...current.visible, [part]: NO_WARNING[part] } }
}

export type CloseStartupQueryAuthorityRequest = {
  id: string
  type: 'closeStartupQueryAuthority'
  payload: { sessionId: string }
}

/** Daemon-wide viewer colours every session answers OSC 10/11 from (v38+). */
export type SetColorQueryReplyColorsRequest = {
  id: string
  type: 'setColorQueryReplyColors'
  payload: { colors: unknown }
}

/** Every connected paired client's theme, replacing the last set; keyed as its pinned sessions' launcherKey (v76+). */
export type SetLauncherColorQueryThemesRequest = {
  id: string
  type: 'setLauncherColorQueryThemes'
  payload: { themes: unknown }
}

/** Granted only to a page that belongs to the app rather than to one computer (Home, Settings). */
export const BRIDGE_APP_PAGE_GRANT = 'appPage'

/** What an app page asks the app itself to do; a computer's page is never granted it. */
export const BRIDGE_APP_VERB = 'native.app.act'

/** Settings can show the phone's Tailscale state and open its native screen. */
export const BRIDGE_TAILSCALE_SETTINGS_GRANT = 'tailscaleSettings'

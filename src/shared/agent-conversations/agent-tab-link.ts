import { encodeWellFormedURIComponent } from '../text/well-formed-uri-component'

export const VIEW_TAB_KEY = 'view/'
export const AGENT_TAB_PREFIX = '#orca-tab='

function agentTabHref(paneKey: string): string {
  return (
    AGENT_TAB_PREFIX +
    encodeWellFormedURIComponent(paneKey).replaceAll('(', '%28').replaceAll(')', '%29')
  )
}

export function agentTabLinks(paneKey: string): { tabHref: string; tabLink: string } {
  const tabHref = agentTabHref(paneKey)
  return { tabHref, tabLink: `[Open tab](${tabHref})` }
}

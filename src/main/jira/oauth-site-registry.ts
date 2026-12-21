import type { JiraSite } from '../../shared/jira/jira-types'

export function mergeJiraOAuthSites(tokenSites: JiraSite[], oauthSites: JiraSite[]): JiraSite[] {
  return [
    ...tokenSites.filter(
      (site) =>
        site.authType === 'server' || !oauthSites.some((entry) => entry.siteUrl === site.siteUrl)
    ),
    ...oauthSites
  ]
}

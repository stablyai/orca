import { shell } from 'electron'

export async function openJiraAuthorizationUrl(href: string): Promise<void> {
  const url = new URL(href)
  if (
    url.origin !== 'https://auth.atlassian.com' ||
    url.pathname !== '/authorize' ||
    url.username ||
    url.password
  ) {
    throw new Error('Invalid Jira authorization URL.')
  }
  await shell.openExternal(url.href)
}

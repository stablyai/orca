export type JiraOAuthConfig = {
  clientId: string
  clientSecret?: string
  port: number
  maxTokenSeconds: number
}

function readJiraOAuthConfig(env: NodeJS.ProcessEnv): JiraOAuthConfig | null {
  const clientId = env.ORCA_JIRA_OAUTH_CLIENT_ID?.trim()
  if (!clientId) {
    return null
  }
  const port = Number(env.ORCA_JIRA_OAUTH_REDIRECT_PORT ?? 8765)
  const maxTokenSeconds = Number(env.ORCA_JIRA_OAUTH_DEV_MAX_TOKEN_SECONDS ?? Infinity)
  return {
    clientId,
    clientSecret: env.ORCA_JIRA_OAUTH_CLIENT_SECRET || undefined,
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : 8765,
    maxTokenSeconds: maxTokenSeconds > 0 ? maxTokenSeconds : Infinity
  }
}

const KEYS = [
  'ORCA_JIRA_OAUTH_CLIENT_ID',
  'ORCA_JIRA_OAUTH_CLIENT_SECRET',
  'ORCA_JIRA_OAUTH_REDIRECT_PORT',
  'ORCA_JIRA_OAUTH_DEV_MAX_TOKEN_SECONDS'
] as const

let backendEnvironment: NodeJS.ProcessEnv = {}

function takeJiraOAuthEnvironment(isPackaged: boolean): NodeJS.ProcessEnv {
  const captured: NodeJS.ProcessEnv = {}
  for (const key of KEYS) {
    if (!isPackaged && process.env[key] !== undefined) {
      captured[key] = process.env[key]
    }
    delete process.env[key]
  }
  return captured
}

export function reserveJiraOAuthBackendEnvironment(isPackaged: boolean): void {
  backendEnvironment = takeJiraOAuthEnvironment(isPackaged)
}

export function jiraOAuthBackendEnvironment(): NodeJS.ProcessEnv {
  return backendEnvironment
}

export function readMainJiraOAuthConfig() {
  return readJiraOAuthConfig(backendEnvironment)
}

export function readDesktopJiraOAuthConfig(isPackaged: boolean) {
  return readJiraOAuthConfig(takeJiraOAuthEnvironment(isPackaged))
}

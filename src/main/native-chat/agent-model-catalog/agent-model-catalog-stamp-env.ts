const CATALOG_ENV =
  /^(OPENAI|CODEX|ANTHROPIC|CLAUDE|OPENCODE|PI|GROK|XAI|GEMINI|GOOGLE|AWS|AZURE|ANTIGRAVITY|AGY)_|_(API_KEY|AUTH_TOKEN|ACCESS_TOKEN|BASE_URL|ENDPOINT)$/i

export function agentModelCatalogStampEnv(
  env: NodeJS.ProcessEnv,
  extraEnv?: Readonly<Record<string, string>>
): [string, string | undefined][] {
  const staged = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(env)) {
    if (CATALOG_ENV.test(key)) {
      staged.set(key, value)
    }
  }
  for (const [key, value] of Object.entries(extraEnv ?? {})) {
    if (!staged.has(key)) {
      staged.set(key, value)
    }
  }
  return [...staged.entries()].sort(([left], [right]) => left.localeCompare(right))
}

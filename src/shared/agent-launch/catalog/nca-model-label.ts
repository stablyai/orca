/** ACP model IDs stay untouched. Only presentation carries the billing source. */
export function ncaSourceTag(modelId: string): 'AP' | 'TP' | 'GW' | undefined {
  const source = modelId.split(/[/:]/, 1)[0].toLowerCase()
  if (source === 'agent-plan') {
    return 'AP'
  }
  if (source === 'team-plan') {
    return 'TP'
  }
  if (source === 'gateway') {
    return 'GW'
  }
  return undefined
}

export function ncaModelLabel(modelId: string, name: string): string {
  const tag = ncaSourceTag(modelId)
  return tag && !name.startsWith(`${tag} · `) ? `${tag} · ${name}` : name
}

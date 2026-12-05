export function feishuIds(value: string): string[] {
  return [...new Set(value.split(/[\s,，]+/).filter(Boolean))]
}

export function feishuIdText(ids: readonly string[] | undefined): string {
  return (ids ?? []).join('\n')
}

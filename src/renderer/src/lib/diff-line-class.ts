export function diffLineClass(line: string): string {
  if (line.startsWith('@@') || line.startsWith('=== ')) {
    return 'bg-muted/60 text-muted-foreground'
  }
  if (line.startsWith('+')) {
    return 'bg-(--diff-added-background) text-(--diff-added)'
  }
  if (line.startsWith('-')) {
    return 'bg-(--diff-removed-background) text-(--diff-removed)'
  }
  return 'text-muted-foreground'
}

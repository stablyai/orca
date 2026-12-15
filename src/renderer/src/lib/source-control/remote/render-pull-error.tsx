const MERGE_COMMAND = 'git pull --no-rebase --no-ff'

export function renderPullError(message: string): React.ReactNode {
  const start = message.indexOf(MERGE_COMMAND)
  if (start === -1) {
    return message
  }

  return (
    <>
      {message.slice(0, start)}
      <code className="inline-block max-w-full overflow-x-auto rounded bg-muted px-0.5 align-bottom font-mono text-2xs whitespace-nowrap text-foreground">
        {MERGE_COMMAND}
      </code>
      {message.slice(start + MERGE_COMMAND.length)}
    </>
  )
}

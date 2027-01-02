import React from 'react'
import { TaskSourceStepRow } from '@/components/settings/tasks/TaskSourceStepRow'
import { BotHowToAsk } from '../connectors/BotHowToAsk'

/** Numbered steps with a hairline between them, as in Settings > Tasks. */
export function LarkSteps(p: { children: React.ReactNode }): React.JSX.Element {
  return <ol className="divide-y divide-border/50">{p.children}</ol>
}

export function LarkStepRow(p: {
  n: number
  title: string
  text?: string
  action?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <TaskSourceStepRow
      index={p.n}
      state="pending"
      title={p.title}
      // The button is taller than the title: it must not push the line below down.
      action={p.action ? <div className="-my-0.5">{p.action}</div> : null}
      className="py-4 first:pt-1 last:pb-1"
    >
      {p.text ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          <BotHowToAsk text={p.text} />
        </p>
      ) : null}
      {p.children ? <div className="pt-2">{p.children}</div> : null}
    </TaskSourceStepRow>
  )
}

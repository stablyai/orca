import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult
} from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import type {
  ModPaneNode,
  ModPanePress
} from '../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-model'

export type ModPaneAct = (
  operation: AgentSessionModPaneOperation
) => Promise<AgentSessionModPaneResult>

const FIELD_CHANGE_DELAY_MS = 300

function sendModPaneInput(
  field: { press: ModPanePress | null; paneId: string; act: ModPaneAct },
  kind: 'change' | 'submit',
  value: string
): void {
  if (field.press) {
    void field.act({ action: 'input', ...field.press, paneId: field.paneId, kind, value })
  }
}

export function ModPaneField({
  node,
  paneId,
  act
}: {
  node: Extract<ModPaneNode, { kind: 'input' }>
  paneId: string
  act: ModPaneAct
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(node.value)
  const drawnValue = useRef(node.value)
  // Handles change with every draw: a change sent late goes with the newest one.
  const latest = useRef({ press: node.press, paneId, act })
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; value: string } | null>(null)
  useEffect(() => {
    latest.current = { press: node.press, paneId, act }
  })
  // The person's typing stands until the agent draws another value, which also drops a change
  // still waiting for the text it replaced.
  useEffect(() => {
    if (node.value !== drawnValue.current) {
      drawnValue.current = node.value
      if (pending.current) {
        clearTimeout(pending.current.timer)
        pending.current = null
      }
      setDraft(node.value)
    }
  }, [node.value])
  // A change still waiting when the field goes (another tab, the panel hidden) is sent, not lost.
  useEffect(
    () => () => {
      const waiting = pending.current
      pending.current = null
      if (waiting) {
        clearTimeout(waiting.timer)
        sendModPaneInput(latest.current, 'change', waiting.value)
      }
    },
    []
  )
  const change = (value: string): void => {
    setDraft(value)
    if (pending.current) {
      clearTimeout(pending.current.timer)
    }
    const timer = setTimeout(() => {
      pending.current = null
      sendModPaneInput(latest.current, 'change', value)
    }, FIELD_CHANGE_DELAY_MS)
    pending.current = { timer, value }
  }
  const submit = (): void => {
    if (pending.current) {
      clearTimeout(pending.current.timer)
      pending.current = null
    }
    sendModPaneInput(latest.current, 'submit', draft)
  }
  const press = node.press
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }
  const fieldProps = {
    value: draft,
    placeholder: node.placeholder ?? undefined,
    disabled: press === null,
    'aria-label': node.label ?? node.placeholder ?? node.key,
    onKeyDown
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {node.label ? <span className="text-xs text-chat-foreground-faint">{node.label}</span> : null}
      <div className="flex min-w-0 items-end gap-2">
        {node.rows > 1 ? (
          <Textarea
            {...fieldProps}
            rows={node.rows}
            className="min-w-0 flex-1"
            onChange={(event) => change(event.target.value)}
          />
        ) : (
          <Input
            {...fieldProps}
            className="h-8 min-w-0 flex-1"
            onChange={(event) => change(event.target.value)}
          />
        )}
        {/* Enter submits a one-line field, so a bar of them keeps its room. */}
        {node.submitLabel !== null || node.rows > 1 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={press === null}
            onClick={submit}
          >
            {node.submitLabel ?? t('components.native-chat.modPanes.submit', 'Submit')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function ModPaneSelect({
  node,
  paneId,
  act
}: {
  node: Extract<ModPaneNode, { kind: 'select' }>
  paneId: string
  act: ModPaneAct
}): React.JSX.Element {
  const [picked, setPicked] = useState(node.value)
  useEffect(() => setPicked(node.value), [node.value])
  const press = node.press
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {node.label ? <span className="text-xs text-chat-foreground-faint">{node.label}</span> : null}
      <Select
        // Empty shows no pick; undefined would leave the last one standing.
        value={picked ?? ''}
        disabled={press === null}
        onValueChange={(value) => {
          setPicked(value)
          if (press) {
            void act({ action: 'select', ...press, paneId, value })
          }
        }}
      >
        <SelectTrigger size="sm" aria-label={node.label ?? node.key} className="min-w-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {node.options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

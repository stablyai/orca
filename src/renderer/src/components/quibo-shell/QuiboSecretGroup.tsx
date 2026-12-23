import type React from 'react'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { isCredentialName } from '../../../../shared/quibo/credential-names'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  QuiboSecretAddress,
  QuiboSecretsReady,
  QuiboSecretSummary
} from '../../../../shared/quibo/organisation-secrets'
import {
  deleteQuiboSecretRpc,
  setQuiboSecretRpc,
  type QuiboSecretsAnswer
} from './quibo-secrets-client'
import { QuiboSecretForm } from './QuiboSecretForm'
import { QuiboSecretRow } from './QuiboSecretRow'
import { useQuiboSecretProblem } from './use-quibo-secret-problem'
import type { QuiboSecretsReading } from './use-quibo-secrets'

type Editing = { kind: 'new' } | { kind: 'replace'; name: string } | null

/** The kept secrets of an organisation, or of one environment of an app, on one computer. */
export function QuiboSecretGroup({
  title,
  description,
  addLabel,
  place,
  target,
  computer,
  secrets,
  overriddenBy,
  reading,
  state
}: {
  title: React.ReactNode
  description: React.ReactNode
  addLabel: string
  place: Omit<QuiboSecretAddress, 'name'>
  target: RuntimeClientTarget
  computer: string
  secrets: readonly QuiboSecretSummary[]
  /** The organisation's names, to mark the ones replaced here. */
  overriddenBy?: readonly QuiboSecretSummary[]
  reading: QuiboSecretsReading
  state: QuiboSecretsReady
}): React.JSX.Element {
  const t = useTranslate()
  const describeProblem = useQuiboSecretProblem(computer)
  const [editing, setEditing] = useState<Editing>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const run = async (change: () => Promise<QuiboSecretsAnswer>): Promise<void> => {
    setBusy(true)
    setProblem(null)
    const answer = await change()
    setBusy(false)
    if (answer.status === 'ready') {
      setEditing(null)
      reading.accept(answer)
      return
    }
    setProblem(describeProblem(answer))
    if (answer.status === 'no-answer') {
      // It may have been saved all the same; only a new read tells.
      reading.reload()
    }
  }
  const save = (name: string, value: string): void =>
    void run(() => setQuiboSecretRpc(target, { ...place, name, value }))

  return (
    <div className="space-y-2" aria-busy={busy || undefined}>
      <SettingsGroup
        title={title}
        description={description}
        wrapAction
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="quibo-secret-add"
            disabled={!state.canSeal || busy || editing !== null}
            onClick={() => setEditing({ kind: 'new' })}
          >
            <Plus className="size-3.5" />
            {addLabel}
          </Button>
        }
      >
        {editing?.kind === 'new' ? (
          <QuiboSecretForm
            taken={secrets.map(({ name }) => name)}
            saving={busy}
            onSave={save}
            onCancel={() => setEditing(null)}
          />
        ) : null}
        {secrets.map(({ name }) =>
          editing?.kind === 'replace' && editing.name === name ? (
            <QuiboSecretForm
              key={name}
              name={name}
              taken={[]}
              saving={busy}
              onSave={save}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <QuiboSecretRow
              key={name}
              address={{ ...place, name }}
              overrides={overriddenBy?.some((secret) => secret.name === name) ?? false}
              heldBack={!place.app && state.guarded && isCredentialName(name)}
              canReveal={target.kind === 'local'}
              canSeal={state.canSeal}
              busy={busy}
              onReplace={() => setEditing({ kind: 'replace', name })}
              onDelete={() => void run(() => deleteQuiboSecretRpc(target, { ...place, name }))}
            />
          )
        )}
        {secrets.length === 0 && editing === null ? (
          <p data-settings-row="" className="py-3 text-xs text-muted-foreground">
            {t('quibo.shell.secrets.none', 'No secrets here yet.')}
          </p>
        ) : null}
      </SettingsGroup>
      {state.canSeal ? null : (
        <p role="status" className="text-xs text-status-warning-text">
          {describeProblem({ status: 'refused', reason: 'cannot-seal' })}
        </p>
      )}
      {target.kind === 'local' || secrets.length === 0 ? null : (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.secrets.revealThere',
            'To see a value, open Quibo on {{computer}}. Values are not sent to other computers.',
            { computer }
          )}
        </p>
      )}
      {problem ? (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  )
}

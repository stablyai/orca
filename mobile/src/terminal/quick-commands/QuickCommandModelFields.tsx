import { listedModelDescribing } from '../../../../src/shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { useState, useEffect } from 'react'
import { ListRow } from '../../components/list/ListGroup'
import { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { AgentSessionModelOption } from '../../../../src/shared/agent-session/options/model-catalog/agent-session-model-option'
import type { QuickCommandDraft } from './quick-command-draft'
import { readMobileQuickCommandModels } from './quick-command-models'

export function QuickCommandModelFields({
  client,
  agent,
  worktreeId,
  draft,
  onChange
}: {
  client: RpcClient
  agent: string
  worktreeId: string
  draft: QuickCommandDraft
  onChange: (patch: Partial<QuickCommandDraft>) => void
}) {
  const t = useMobileTranslation()
  const [models, setModels] = useState<AgentSessionModelOption[]>([])
  const [field, setField] = useState<'model' | 'effort' | null>(null)
  useEffect(() => {
    let stale = false
    void readMobileQuickCommandModels(client, agent, worktreeId).then((rows) => {
      if (!stale) {
        setModels(rows)
      }
    })
    return () => {
      stale = true
    }
  }, [agent, client, worktreeId])
  const selected = draft.model
    ? listedModelDescribing(models, undefined, draft.model)
    : models.find((row) => row.isDefault)
  const efforts = selected?.efforts ?? []
  const defaultLabel = t('bots.settings.modelDefault', 'Default')
  const modelLabel = t('bots.settings.model', 'Model')
  const effortLabel = t('bots.settings.effort', 'Effort')
  const choices =
    field === 'model' ? models.map((row) => ({ value: row.id, label: row.label })) : efforts
  return (
    <>
      {models.length || draft.model ? (
        <ListRow
          title={modelLabel}
          value={
            draft.model
              ? selected?.id === draft.model
                ? selected.label
                : draft.model
              : defaultLabel
          }
          navigates
          onPress={() => setField('model')}
        />
      ) : null}
      {efforts.length || draft.effort ? (
        <ListRow
          title={effortLabel}
          value={
            efforts.find((row) => row.value === draft.effort)?.label ?? draft.effort ?? defaultLabel
          }
          navigates
          onPress={() => setField('effort')}
        />
      ) : null}
      {field && (
        <ActionSheetModal
          visible
          title={field === 'model' ? modelLabel : effortLabel}
          onClose={() => setField(null)}
          actions={[{ value: undefined, label: defaultLabel }, ...choices].map(
            ({ value, label }) => ({
              label,
              checked: draft[field] === value,
              onPress: () => {
                if (value !== draft[field]) {
                  onChange(
                    field === 'model' ? { model: value, effort: undefined } : { effort: value }
                  )
                }
              }
            })
          )}
        />
      )}
    </>
  )
}

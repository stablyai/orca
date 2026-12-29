import type React from 'react'
import { useState } from 'react'
import { normalizeNodeDistMirrorUrl } from '../../../../../../shared/node-runtime/node-dist-mirror'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { nodeDistMirrorRefusalText } from '@/ssh/ssh-host-node-download-copy'
import { ThisComputerScopeLabel } from '../../host-scope/setting-scope-label'

type MirrorDraft = { source: string; text: string; error: string | null }

type NodeDistMirrorSettingFieldProps = {
  value: string | undefined
  onCommit: (value: string) => void | Promise<void>
}

/** Where Orca downloads the Node it installs on SSH and WSL servers, when nodejs.org is out of reach. */
export function NodeDistMirrorSettingField({
  value,
  onCommit
}: NodeDistMirrorSettingFieldProps): React.JSX.Element {
  const t = useTranslate()
  const source = value ?? ''
  const [draft, setDraft] = useState<MirrorDraft>({ source, text: source, error: null })
  // Store reconciliation so returning source values cannot revive an obsolete draft.
  const current: MirrorDraft =
    draft.source === source ? draft : { source, text: source, error: null }
  if (current !== draft) {
    setDraft(current)
  }

  const commit = async (): Promise<void> => {
    const normalized = normalizeNodeDistMirrorUrl(current.text)
    if (!normalized.ok) {
      setDraft({ ...current, error: nodeDistMirrorRefusalText(normalized.reason) })
      return
    }
    setDraft({ source, text: normalized.value, error: null })
    if (normalized.value !== source) {
      await onCommit(normalized.value)
    }
  }

  useSaveBeforeWindowClose(current.text, async () => {
    if (current.text !== source) {
      await commit()
    }
  })

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <Label htmlFor="settings-node-dist-mirror-url">
          {t(
            'auto.components.settings.AdvancedNetworkSettingsSection.nodeDistMirrorLabel',
            'Node.js Download Mirror'
          )}
        </Label>
        <ThisComputerScopeLabel />
      </div>
      <Input
        id="settings-node-dist-mirror-url"
        value={current.text}
        onChange={(e) => setDraft({ ...current, text: e.target.value, error: null })}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur()
          }
        }}
        placeholder={t(
          'auto.components.settings.AdvancedNetworkSettingsSection.nodeDistMirrorPlaceholder',
          'https://mirror.example.com/nodejs/dist'
        )}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        aria-invalid={current.error ? true : undefined}
        className="font-mono text-xs"
      />
      {current.error ? (
        <p className="text-xs text-destructive">{current.error}</p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.AdvancedNetworkSettingsSection.nodeDistMirrorDescription',
            'Optional Node mirror for SSH and WSL installs. Orca checks files against the expected release.'
          )}
        </p>
      )}
    </div>
  )
}

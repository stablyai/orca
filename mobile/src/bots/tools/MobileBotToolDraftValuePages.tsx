import { freeBotToolName } from '../../../../src/shared/bot-tools'
import {
  hasSavedValue,
  type BotToolDraft,
  type SecretDraft
} from '../../../../src/shared/bots/tools/bot-tool-draft'
import { createNonSecureContextUuid as createUuid } from '../../../../src/shared/identifiers/non-secure-context-uuid'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileBotToolValuePage } from './MobileBotToolValuePage'

/** Renames the tool, offering a free name when the typed one is taken. */
export function BotToolNamePage({
  name,
  taken,
  onCancel,
  onDone
}: {
  name: string
  taken: ReadonlySet<string>
  onCancel: () => void
  onDone: (name: string) => void
}) {
  const t = useMobileTranslation()
  const label = t('bots.tools.serverName', 'Server name')
  return (
    <MobileBotToolValuePage
      title={label}
      initial={[name]}
      fields={() => [{ label, required: true, maxLength: 64 }]}
      problem={([typed]) => {
        const next = typed.trim()
        return taken.has(next)
          ? {
              text: t(
                'bots.tools.nameTaken',
                'A tool named {{name}} already exists. Choose another name.',
                { name: next }
              ),
              fix: {
                label: t('bots.tools.useName', 'Use {{name}}', {
                  name: freeBotToolName(next, taken)
                }),
                values: [freeBotToolName(next, taken)]
              }
            }
          : null
      }}
      onCancel={onCancel}
      onDone={([next]) => onDone(next.trim())}
    />
  )
}

/** Changes or removes one argument; a null index adds one. */
export function BotToolArgumentPage({
  args,
  index,
  onCancel,
  onDone
}: {
  args: BotToolDraft['args']
  index: number | null
  onCancel: () => void
  onDone: (args: BotToolDraft['args']) => void
}) {
  const t = useMobileTranslation()
  return (
    <MobileBotToolValuePage
      title={t('bots.tools.argument', 'Argument')}
      initial={[index === null ? '' : args[index].value]}
      fields={() => [{ label: t('bots.tools.argument', 'Argument') }]}
      remove={
        index === null
          ? undefined
          : {
              label: t('bots.tools.removeArgument', 'Remove argument'),
              onPress: () => onDone(args.filter((_, i) => i !== index))
            }
      }
      onCancel={onCancel}
      onDone={([value]) =>
        onDone(
          index === null
            ? [...args, { id: createUuid(), value }]
            : args.map((arg, i) => (i === index ? { ...arg, value } : arg))
        )
      }
    />
  )
}

/** Changes or removes one header or variable; a null index adds one. */
export function BotToolSecretPage({
  kind,
  secrets,
  index,
  onCancel,
  onDone
}: {
  kind: 'header' | 'env'
  secrets: SecretDraft[]
  index: number | null
  onCancel: () => void
  onDone: (secrets: SecretDraft[]) => void
}) {
  const t = useMobileTranslation()
  const header = kind === 'header'
  const row = index === null ? null : secrets[index]
  // The saved value stays only under its saved name; any other name needs a new value.
  const keeps = (key: string) => hasSavedValue({ key: key.trim(), savedKey: row?.savedKey }, kind)
  return (
    <MobileBotToolValuePage
      title={header ? t('bots.tools.header', 'Header') : t('bots.tools.variable', 'Variable')}
      initial={[row?.key ?? '', row?.value ?? '']}
      fields={([key]) => [
        { label: t('bots.tools.keyPlaceholder', 'Name'), required: true, maxLength: 256 },
        {
          label: t('bots.tools.valuePlaceholder', 'Value'),
          secret: true,
          maxLength: 4096,
          required: !keeps(key),
          placeholder: keeps(key)
            ? t('bots.tools.savedPlaceholder', 'Saved value · enter to replace')
            : undefined
        }
      ]}
      remove={
        index === null
          ? undefined
          : {
              label: header
                ? t('bots.tools.removeHeaderRow', 'Remove header')
                : t('bots.tools.removeVariableRow', 'Remove variable'),
              onPress: () => onDone(secrets.filter((_, i) => i !== index))
            }
      }
      onCancel={onCancel}
      onDone={([key, value]) => {
        const next = {
          id: row?.id ?? createUuid(),
          key: key.trim(),
          value,
          savedKey: row?.savedKey
        }
        onDone(
          index === null ? [...secrets, next] : secrets.map((r, i) => (i === index ? next : r))
        )
      }}
    />
  )
}

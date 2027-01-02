import { useTranslate } from '@/i18n/use-translate'

const tagClassName =
  'shrink-0 rounded-[4px] bg-foreground/7 px-[5px] py-px text-[10.5px] leading-[14px] text-muted-foreground'

export function AgentPickerModelTags({
  modelId,
  legacy
}: {
  modelId?: string | null
  legacy?: boolean
}) {
  const t = useTranslate()
  // The catalog has no pricing data. Show the literal suffix, never infer a tier from a label.
  const freeSuffix = modelId?.match(/-free$/)?.[0]
  return (
    <>
      {freeSuffix ? (
        <span
          className={tagClassName}
          title={t(
            'agentPicker.freeSuffixHint',
            'Model ID ends in {{suffix}}. Check pricing with the provider.',
            { suffix: freeSuffix }
          )}
        >
          {freeSuffix}
        </span>
      ) : null}
      {legacy ? (
        <span data-legacy-tag="" className={tagClassName}>
          {t('agentPicker.legacyTag', 'Legacy')}
        </span>
      ) : null}
    </>
  )
}

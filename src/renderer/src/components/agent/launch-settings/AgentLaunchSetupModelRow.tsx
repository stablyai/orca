import { AgentPickerModelRow } from '../AgentPickerModelRow'

export function AgentLaunchSetupModelRow({
  model,
  detail,
  currentModel,
  modelInArguments,
  browsing,
  query,
  disabled,
  onPick
}: {
  model: { id: string; label: string; legacy?: boolean; unlisted?: true }
  detail?: string
  currentModel?: string
  modelInArguments: boolean
  browsing: boolean
  query: string
  disabled: boolean
  onPick: (model: string) => void
}): React.JSX.Element {
  const current = !browsing && (model.unlisted || (currentModel === model.id && !modelInArguments))
  return (
    <AgentPickerModelRow
      key={model.id}
      value={model.id}
      label={model.label}
      detail={detail}
      legacy={Boolean(query.trim() && model.legacy)}
      current={current}
      disabled={disabled}
      onSelect={() => (!browsing && model.unlisted) || onPick(model.id)}
    />
  )
}

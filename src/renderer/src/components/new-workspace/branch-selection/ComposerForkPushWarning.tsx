import { AlertTriangle } from 'lucide-react'

export function ComposerForkPushWarning({ warning }: { warning: string }): React.JSX.Element {
  return (
    <p className="flex items-start gap-1.5 text-[11px] text-yellow-600 dark:text-yellow-500">
      <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
      <span>{warning}</span>
    </p>
  )
}

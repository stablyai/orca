import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { wslHostSetupFailureActions } from '@/runtime/hosts/wsl/wsl-host-setup-failure-actions'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'

/** Under an inline setup error: open the mirror setting, copy the full text. */
export function WslHostSetupFailureButtons({
  refusal,
  onLeave,
  only
}: {
  refusal: Pick<Extract<WslHostAddResult, { ok: false }>, 'errorCode' | 'failureDetail'>
  /** Closes the dialog the error sits in, before Settings opens behind it. */
  onLeave?: () => void
  only?: 'mirror'
}): React.JSX.Element | null {
  const t = useTranslate()
  const actions = wslHostSetupFailureActions(refusal, t).filter(({ id }) => !only || id === only)
  return actions.length === 0 ? null : (
    <div className="flex flex-wrap gap-2">
      {actions.map(({ id, label, run }) => (
        <Button
          key={id}
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            if (id === 'mirror') {
              onLeave?.()
            }
            run()
          }}
        >
          {label}
        </Button>
      ))}
    </div>
  )
}

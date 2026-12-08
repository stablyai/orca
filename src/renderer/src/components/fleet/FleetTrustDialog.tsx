import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import type { HostTrustTier } from '../../../../shared/orchestration/hosts/host-registry-contract'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  FLEET_TRUST_CHOICES,
  fleetTrustChoice
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { FleetDialogFrame } from './FleetDialogFrame'
import type { FleetActions } from './use-fleet-actions'

/** The owner's trust in a host; owner trust needs a second look before it is given. */
export function FleetTrustDialog({
  host,
  actions
}: {
  host: FleetHost
  actions: FleetActions
}): React.JSX.Element {
  const t = useTranslate()
  const [tier, setTier] = useState<HostTrustTier>(host.trust === 'none' ? 'restricted' : host.trust)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const givesOwner = tier === 'owner' && host.trust !== 'owner'
  return (
    <FleetDialogFrame
      title={t('fleet.trustDialog.signInTitle', 'How agents sign in on {{name}}', {
        name: host.name
      })}
      description={
        givesOwner
          ? t(
              'fleet.trustDialog.lendConfirm',
              'Logins from coordinator gives {{name}} full access, this coordinator’s logins included. Choose it only for a machine you control.',
              { name: host.name }
            )
          : host.trust === 'none'
            ? fleetTrustChoice(t, 'none').help
            : undefined
      }
      confirmLabel={
        givesOwner
          ? t('fleet.trustDialog.lendLogins', 'Lend logins')
          : t('fleet.dialog.save', 'Save')
      }
      busy={busy}
      disabled={tier === host.trust}
      onClose={actions.closeDialog}
      onConfirm={() => {
        setBusy(true)
        setFailure(null)
        void actions.setTrust(host, tier).then((outcome) => {
          if (outcome.kind === 'set') {
            actions.closeDialog()
            return
          }
          setBusy(false)
          setFailure(
            outcome.kind === 'refused'
              ? t('fleet.action.failed', 'The coordinator refused: {{reason}}', {
                  reason: outcome.reason
                })
              : t(
                  'fleet.trustDialog.kept',
                  '{{name}} is still at {{tier}}: the coordinator did not keep the change.',
                  {
                    name: host.name,
                    tier: fleetTrustChoice(t, outcome.trust ?? host.trust).label
                  }
                )
          )
        })
      }}
    >
      <RadioGroup
        value={tier}
        onValueChange={(value) => {
          const next = FLEET_TRUST_CHOICES.find((tier) => tier === value)
          if (next) {
            setTier(next)
          }
        }}
        aria-label={t('fleet.trustDialog.signInLabel', 'How agents sign in')}
      >
        {FLEET_TRUST_CHOICES.map((value) => {
          const choice = fleetTrustChoice(t, value)
          return (
            <label key={value} className="flex cursor-pointer items-start gap-2 text-sm">
              <RadioGroupItem value={value} className="mt-0.5" />
              <span className="grid gap-0.5">
                <span>{choice.label}</span>
                <span className="text-xs text-muted-foreground">{choice.help}</span>
              </span>
            </label>
          )
        })}
      </RadioGroup>
      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure}
        </p>
      ) : null}
    </FleetDialogFrame>
  )
}

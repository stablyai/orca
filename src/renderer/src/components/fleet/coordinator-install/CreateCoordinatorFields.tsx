import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { coordinatorInstallProblemText } from './coordinator-install-problem-text'
import type {
  CoordinatorInstallField,
  CoordinatorInstallForm
} from '../../../../../shared/orchestration/coordinator-install/coordinator-install-command'

export type CoordinatorFormText = Omit<CoordinatorInstallForm, 'port'> & { port: string }

/** The form's fields; HA's replica store inputs show only while HA is checked. */
export function CreateCoordinatorFields({
  form,
  problems,
  editing,
  haLocked,
  imageKnown,
  onChange
}: {
  form: CoordinatorFormText
  problems: readonly CoordinatorInstallField[]
  editing: boolean
  /** Editing an HA set: turning HA off in place is refused by the chart. */
  haLocked: boolean
  imageKnown: boolean
  onChange: (patch: Partial<CoordinatorFormText>) => void
}): React.JSX.Element {
  const t = useTranslate()
  // A problem shows once the field has text; an empty required field only blocks the button.
  const shown = (key: CoordinatorInstallField, value: string): boolean =>
    value !== '' && problems.includes(key)
  const below = (key: CoordinatorInstallField, value: string, hint?: string) =>
    shown(key, value) ? (
      <span className="text-xs text-destructive">{coordinatorInstallProblemText(key, t)}</span>
    ) : hint ? (
      <span className="text-xs text-muted-foreground">{hint}</span>
    ) : null
  const recommended = (value: string): string =>
    t('fleet.coordinatorInstall.recommended', 'Recommended: {{value}}', { value })
  const field = (
    key: Exclude<CoordinatorInstallField, `s3.${string}`>,
    label: string,
    hint?: string,
    placeholder?: string
  ): React.JSX.Element => (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <Input
        value={form[key]}
        placeholder={placeholder}
        disabled={editing && (key === 'name' || key === 'namespace' || key === 'address')}
        aria-invalid={shown(key, form[key]) ? true : undefined}
        onChange={(event) => onChange({ [key]: event.target.value })}
      />
      {below(key, form[key], hint)}
    </label>
  )
  const s3Field = (key: keyof CoordinatorInstallForm['s3'], label: string, hint: string) => (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <Input
        value={form.s3[key]}
        aria-invalid={shown(`s3.${key}`, form.s3[key]) ? true : undefined}
        onChange={(event) => onChange({ s3: { ...form.s3, [key]: event.target.value } })}
      />
      {below(`s3.${key}`, form.s3[key], hint)}
    </label>
  )
  return (
    <div className="scrollbar-sleek grid max-h-[60vh] gap-3 overflow-y-auto pr-1">
      {field(
        'name',
        t('fleet.coordinatorInstall.name', 'Name'),
        `${t('fleet.coordinatorInstall.nameHint', 'The helm release; lowercase letters, digits and dashes.')} ${recommended('orca-coordinator')}`
      )}
      {field(
        'namespace',
        t('fleet.coordinatorInstall.namespace', 'Namespace'),
        recommended('orca-coordinator')
      )}
      <div className="grid grid-cols-[1fr_6rem] gap-3">
        {field(
          'address',
          t('fleet.coordinatorInstall.address', 'Address'),
          t(
            'fleet.coordinatorInstall.addressHint',
            'The private IP of its LoadBalancer Service, as hosts, clients and pool members reach it. Pairing and join links carry it.'
          ),
          '10.0.0.10'
        )}
        {field('port', t('fleet.coordinatorInstall.port', 'Port'), recommended('6768'))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {field(
          'storageSize',
          t('fleet.coordinatorInstall.storageSize', 'Storage'),
          `${t('fleet.coordinatorInstall.storageHint', 'A persistent volume per replica, always.')} ${recommended('20Gi')}`
        )}
        {field(
          'storageClass',
          t('fleet.coordinatorInstall.storageClass', 'Disk class'),
          t('fleet.coordinatorInstall.storageClassHint', 'Empty: the cluster default.'),
          t('fleet.coordinatorInstall.clusterDefault', 'cluster default')
        )}
      </div>
      {field(
        'image',
        t('fleet.coordinatorInstall.image', 'Image'),
        imageKnown
          ? recommended(
              t('fleet.coordinatorInstall.workerImage', 'this coordinator’s worker image')
            )
          : t(
              'fleet.coordinatorInstall.noImage',
              'No worker image known here: enter repository@sha256:… (a digest, not a tag).'
            )
      )}
      <label className="flex items-start gap-2 text-sm">
        <Checkbox
          checked={form.ha}
          disabled={haLocked}
          onCheckedChange={(checked) => onChange({ ha: checked === true })}
          className="mt-0.5"
        />
        <span className="grid gap-0.5">
          <span>{t('fleet.coordinatorInstall.ha', 'High availability')}</span>
          <span className="text-xs text-muted-foreground">
            {haLocked
              ? t(
                  'fleet.coordinatorInstall.haLocked',
                  'On. An HA set cannot turn HA off in place; install a new single coordinator instead.'
                )
              : form.ha
                ? t(
                    'fleet.coordinatorInstall.haOn',
                    'Two replicas, Lease election, takeover in about 8 s, a stale leader fenced. Each keeps its own volume; the leader’s databases are copied to an S3-compatible bucket that must support conditional writes.'
                  )
                : `${t('fleet.coordinatorInstall.haOff', 'Off: one coordinator on one volume.')} ${recommended(t('fleet.coordinatorInstall.off', 'off'))}`}
          </span>
        </span>
      </label>
      {form.ha ? (
        <div className="grid gap-3 border-l border-border pl-3">
          {s3Field(
            'endpoint',
            t('fleet.coordinatorInstall.s3Endpoint', 'S3 endpoint'),
            t('fleet.coordinatorInstall.s3EndpointHint', 'e.g. https://s3.example.com')
          )}
          {s3Field(
            'bucket',
            t('fleet.coordinatorInstall.s3Bucket', 'Bucket'),
            recommended('orca-coordinator-replica')
          )}
          {s3Field(
            'credentialsSecret',
            t('fleet.coordinatorInstall.s3Secret', 'Credentials Secret'),
            t(
              'fleet.coordinatorInstall.s3SecretHint',
              'A Secret in the namespace with AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY; create it before installing.'
            )
          )}
        </div>
      ) : null}
    </div>
  )
}

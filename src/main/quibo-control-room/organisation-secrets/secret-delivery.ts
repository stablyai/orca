import { getHostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import type { HostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import type { ProjectSecretBindingSummary } from '../../../shared/project/secrets/project-secret-types'
import type { QuiboAppSecretsState } from '../../../shared/quibo/organisation-secrets'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { KeptSecret, SecretDelivery, SecretFile } from './secret-file'
import { openSecret } from './secret-sealing'

export type SecretDeliveryHost = Pick<OrcaRuntimeService, 'listProjects' | 'updateProject'>
type Bindings = Pick<
  HostProjectSecretBindingStore,
  'listSummaries' | 'setBinding' | 'deleteBinding'
>
type DeliveryInput = {
  file: SecretFile
  save: () => Promise<void>
  /** Every organisation of this computer. */
  orgIds: readonly string[]
  host: SecretDeliveryHost
  bindings?: Bindings
  /** Look at this app only. */
  projectId?: string
}

/** How the app stands with one organisation. Two organisations never share an app's secrets. */
export function appSharing(
  { apps }: SecretFile,
  orgIds: readonly string[],
  orgId: string,
  projectId: string
): QuiboAppSecretsState['sharing'] {
  if (!orgIds.includes(orgId) || (apps[orgId] && !apps[orgId].includes(projectId))) {
    return 'not-matched'
  }
  if (orgIds.some((id) => id !== orgId && apps[id]?.includes(projectId))) {
    return 'several-organisations'
  }
  return orgIds.every((id) => apps[id]) ? 'given' : 'apps-unread'
}

const isOurs = (
  delivery: SecretDelivery | undefined,
  binding: ProjectSecretBindingSummary | undefined
): boolean =>
  delivery !== undefined &&
  binding?.kind === 'host-vault' &&
  (delivery.boundAt === null || delivery.boundAt === binding.updatedAt)

class AppDelivery {
  constructor(
    private readonly projectId: string,
    private readonly input: DeliveryInput,
    private readonly bindings: Bindings
  ) {}

  private config() {
    return this.input.host.listProjects().find(({ id }) => id === this.projectId)?.config
  }

  private find(name: string): SecretDelivery | undefined {
    return this.input.file.deliveries.find(
      (entry) => entry.projectId === this.projectId && entry.name === name
    )
  }

  private async put(name: string, next: SecretDelivery | null): Promise<void> {
    const { file, save } = this.input
    file.deliveries = [
      ...file.deliveries.filter(
        (entry) => entry.projectId !== this.projectId || entry.name !== name
      ),
      ...(next ? [next] : [])
    ]
    await save()
  }

  private declares(name: string): boolean {
    return (this.config()?.secretDeclarations ?? []).some((entry) => entry.name === name)
  }

  private declare(name: string, wanted: boolean): void {
    const config = this.config()
    const others = (config?.secretDeclarations ?? []).filter((entry) => entry.name !== name)
    this.input.host.updateProject(this.projectId, {
      config: {
        ...config,
        // Not required: another computer with this app may not have the organisation's value.
        secretDeclarations: wanted ? [...others, { name, required: false }] : others
      }
    })
  }

  /** Leaves the app with its own value, else the organisation's, else none. */
  async settle(name: string, secret: KeptSecret | undefined): Promise<void> {
    const binding = (await this.bindings.listSummaries(this.projectId)).find(
      (entry) => entry.name === name
    )
    const delivery = this.find(name)
    const ours = isOurs(delivery, binding)
    const appOwns =
      (binding !== undefined && !ours) || Object.hasOwn(this.config()?.envVars ?? {}, name)
    if (!secret || appOwns) {
      if (!delivery) {
        return
      }
      if (ours) {
        await this.bindings.deleteBinding(this.projectId, name)
      }
      if (delivery.declared && (ours || !binding) && this.declares(name)) {
        this.declare(name, false)
      }
      await this.put(name, null)
      return
    }
    const declared = !this.declares(name)
    if (!ours || delivery?.boundAt == null || delivery.revision !== secret.revision) {
      const value = await openSecret(secret, secret.sealed)
      const next = {
        projectId: this.projectId,
        name,
        revision: secret.revision,
        declared: delivery?.declared || declared
      }
      // Recorded first: a copy left by a crash must not pass for the app's own.
      await this.put(name, { ...next, boundAt: null })
      const { updatedAt } = await this.bindings.setBinding({
        projectId: this.projectId,
        name,
        kind: 'host-vault',
        literalValue: value
      })
      await this.put(name, { ...next, boundAt: updatedAt })
    }
    if (declared) {
      const current = this.find(name)
      if (current && !current.declared) {
        await this.put(name, { ...current, declared: true })
      }
      this.declare(name, true)
    }
  }
}

/** Makes the bindings of every app match the organisations' secrets. False when some could not be changed. */
export async function deliverSecrets(input: DeliveryInput): Promise<boolean> {
  const { file, orgIds, host } = input
  const bindings = input.bindings ?? getHostProjectSecretBindingStore()
  const orgSecrets = file.secrets.filter(({ projectId }) => projectId === null)
  const known = new Set(host.listProjects().map(({ id }) => id))
  const projectIds = input.projectId
    ? [input.projectId]
    : new Set([
        ...orgIds.flatMap((id) => file.apps[id] ?? []),
        ...file.deliveries.map(({ projectId }) => projectId)
      ])
  let complete = true
  for (const projectId of projectIds) {
    const owner = orgIds.find((id) => appSharing(file, orgIds, id, projectId) === 'given')
    const wanted = new Map(
      orgSecrets.filter(({ orgId }) => orgId === owner).map((secret) => [secret.name, secret])
    )
    const delivered = file.deliveries.filter((entry) => entry.projectId === projectId)
    const app = new AppDelivery(projectId, input, bindings)
    for (const name of new Set([...wanted.keys(), ...delivered.map((entry) => entry.name)])) {
      const secret = wanted.get(name)
      const current = delivered.find((entry) => entry.name === name)
      // An app of another Orca profile is not listed now; its copy may only go, not change.
      if (!known.has(projectId) && (!current || current.revision === secret?.revision)) {
        continue
      }
      try {
        await app.settle(name, known.has(projectId) ? secret : undefined)
      } catch {
        complete = false
      }
    }
  }
  return complete
}

/** After an organisation left this computer; `orgIds` are the ones that stay. */
export async function withdrawDeliveries(input: DeliveryInput): Promise<boolean> {
  const { file, save, orgIds } = input
  file.apps = Object.fromEntries(Object.entries(file.apps).filter(([id]) => orgIds.includes(id)))
  await save()
  return deliverSecrets(input)
}

/** Names the app has its own Development value for, and names only Quibo put in its list. */
export async function describeAppDelivery(
  { file, host, bindings = getHostProjectSecretBindingStore() }: Omit<DeliveryInput, 'save'>,
  projectId: string,
  orgSecretNames: readonly string[]
): Promise<Pick<QuiboAppSecretsState, 'overridden' | 'addedNames'>> {
  const summaries = await bindings.listSummaries(projectId)
  const envVars = host.listProjects().find(({ id }) => id === projectId)?.config?.envVars ?? {}
  const deliveries = file.deliveries.filter((entry) => entry.projectId === projectId)
  const overridden = orgSecretNames.filter((name) => {
    const binding = summaries.find((entry) => entry.name === name)
    const delivery = deliveries.find((entry) => entry.name === name)
    return Object.hasOwn(envVars, name) || (binding !== undefined && !isOurs(delivery, binding))
  })
  return {
    overridden,
    addedNames: deliveries.filter(({ declared }) => declared).map(({ name }) => name)
  }
}

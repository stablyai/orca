import { vibeAutoPermissionOffered } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { acpSelectChoices } from './acp-select-choices'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { withLiveCatalogListing } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { AcpStructuredOptions } from './acp-structured-options'
import { acpSessionAcceptsImages } from '../protocol/acp-image-capability'

function offersPermission(options: AcpStructuredOptions, value: string | undefined) {
  const id = options.permissionConfigId()
  const selector = options.configOptions.find((entry) => entry.id === id)
  return (
    selector?.type === 'select' &&
    acpSelectChoices(selector).some((choice) => choice.value === value)
  )
}

export async function readAcpLiveOptions(
  session: Parameters<typeof acpSessionAcceptsImages>[0] & {
    spec: Pick<AcpLaunchSpec, 'agent' | 'dialect'>
    options: AcpStructuredOptions
    turns?: { readonly steersMail: boolean } | null
    permissionModes?: Readonly<Partial<Record<string, string>>>
  },
  permissionModes?: typeof session.permissionModes
) {
  const acceptsImages = await acpSessionAcceptsImages(session)
  // Only startup establishes config resolution; later reads may reflect changed picks.
  const options = withLiveCatalogListing(session.options.read())
  const steering: 'inject' | 'queue' =
    session.turns?.steersMail || session.options.hasSteerCommand ? 'inject' : 'queue'
  const vibe = session.spec.agent === 'mistral-vibe'
  const readPermissions = () => {
    const modes = permissionModes ?? session.permissionModes
    const reportedPermissionMode = session.options.reportedPermissionMode(modes)
    return {
      reportedPermissionMode,
      ...(vibe
        ? {
            autoPermissionOffered: vibeAutoPermissionOffered(
              offersPermission(session.options, modes?.auto),
              reportedPermissionMode
            )
          }
        : {})
    }
  }
  const answering = session.options.answering
  return {
    ...options,
    ...(answering &&
    answering.model === (session.options.settledSelection?.model ?? options.current.model)
      ? { answeringFor: answering.input }
      : {}),
    current: { ...options.current, ...readPermissions() },
    ...(vibe ? { readPermissions } : {}),
    acceptsImages,
    steering
  }
}

import { withLiveCatalogListing } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { AcpStructuredOptions } from './acp-structured-options'
import { acpSessionAcceptsImages } from '../protocol/acp-image-capability'

export async function readAcpLiveOptions(
  session: Parameters<typeof acpSessionAcceptsImages>[0] & {
    options: AcpStructuredOptions
    turns?: { readonly steersMail: boolean } | null
    permissionModes?: Readonly<Partial<Record<string, string>>>
  },
  permissionModes = session.permissionModes
) {
  const acceptsImages = await acpSessionAcceptsImages(session)
  // Only startup establishes config resolution; later reads may reflect changed picks.
  const options = withLiveCatalogListing(session.options.read())
  const steering: 'inject' | 'queue' =
    session.turns?.steersMail || session.options.hasSteerCommand ? 'inject' : 'queue'
  const answering = session.options.answering
  return {
    ...options,
    ...(answering &&
    answering.model === (session.options.settledSelection?.model ?? options.current.model)
      ? { answeringFor: answering.input }
      : {}),
    current: {
      ...options.current,
      reportedPermissionMode: session.options.reportedPermissionMode(permissionModes)
    },
    acceptsImages,
    steering
  }
}

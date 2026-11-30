import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import {
  isConnectorFileId,
  isConnectorFileType,
  isSlackMessageRef
} from '../../shared/connector-asker-file-validation'

export const MAX_ASKER_IMAGES = 4
export const MAX_ASKER_IMAGE_BYTES = 10 * 1024 * 1024

// A file the request lists under its words, as Orca Cloud writes one: `[image: name, file F0123]`.
const IMAGE_LINE = /^\[image: .+, file ([A-Za-z0-9]{1,64})\]$/
const FILE_LINE = /^\[(?:image|file): .+, file [A-Za-z0-9]{1,64}\]$|^\[file Slack does not show\]$/

/** The ids of the images a request lists, in order, up to the most a turn takes. Only the lines at
 *  its very end are a list: the same words typed higher up are the person's own. */
function askerImageIds(text: string): string[] {
  const lines = text.trimEnd().split('\n')
  const ids: string[] = []
  for (let index = lines.length - 1; index >= 0 && FILE_LINE.test(lines[index]!); index -= 1) {
    const id = IMAGE_LINE.exec(lines[index]!)?.[1]
    if (id) {
      ids.unshift(id)
    }
  }
  return [...new Set(ids)].slice(0, MAX_ASKER_IMAGES)
}

type ImageRequest = { ref: string; fileId: string; earlier: boolean; size?: number }

function* earlierImageRequests(asker: ConnectorAsker | undefined): Generator<ImageRequest> {
  const messages = asker?.earlierOwn?.messages ?? []
  for (const { messageRef, files } of messages.toReversed()) {
    if (!messageRef || !isSlackMessageRef(messageRef)) {
      continue
    }
    for (const { id, type, size } of files ?? []) {
      if (isConnectorFileId(id) && isConnectorFileType(type) && /^image\//i.test(type)) {
        yield { ref: messageRef, fileId: id, earlier: true, size }
      }
    }
  }
}

export function hasEarlierImages(source: string, asker: ConnectorAsker | undefined): boolean {
  if (source !== 'slack') {
    return false
  }
  for (const { size } of earlierImageRequests(asker)) {
    if (size === undefined || size <= MAX_ASKER_IMAGE_BYTES) {
      return true
    }
  }
  return false
}

export function* imageRequests(
  source: string,
  asker: ConnectorAsker | undefined,
  later: readonly { asker?: ConnectorAsker }[],
  directOnly: boolean
): Generator<ImageRequest> {
  for (const from of [asker, ...later.map((next) => next.asker)]) {
    if (from?.messageRef) {
      for (const fileId of askerImageIds(from.text)) {
        yield { ref: from.messageRef, fileId, earlier: false }
      }
    }
  }
  // The cloud never batches a bare mention as a follow-up (connectorDeliveryUnits).
  if (source === 'slack' && !directOnly) {
    yield* earlierImageRequests(asker)
  }
}

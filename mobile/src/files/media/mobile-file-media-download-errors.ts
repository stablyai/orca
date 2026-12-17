import { translate } from '../../i18n/mobile-i18n'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { isTerminalArtifactGrantError } from '../terminal-artifacts/terminal-artifact-grant-error'

// Typed so the shell can tell the page an update is needed; retrying cannot help.
export class MobileMediaHostOutdatedError extends Error {
  constructor() {
    super('Update Orca on your desktop to preview media files on mobile')
    this.name = 'MobileMediaHostOutdatedError'
  }
}

// Typed so the shell can name the limit to the page; retrying cannot help.
export class MobileMediaTooLargeError extends Error {
  constructor(
    message = translate(
      'files.mediaPreview.tooLarge',
      'Files larger than {{max}} MB cannot be previewed on mobile',
      { max: 256 }
    )
  ) {
    super(message)
    this.name = 'MobileMediaTooLargeError'
  }
}

// Retrying reads the file as it is now, so the shell offers Retry.
export class MobileMediaChangedError extends Error {
  constructor() {
    super(
      translate(
        'files.fileMediaDownload.fileChanged',
        'File changed during download. Retry the preview'
      )
    )
    this.name = 'MobileMediaChangedError'
  }
}

// The host forgot the file's grant and could not renew it; only a fresh tap on the link mints one.
export class MobileMediaLinkExpiredError extends Error {
  constructor() {
    super(
      translate(
        'files.fileMediaDownload.linkExpired',
        'This link expired. Tap it again in the conversation'
      )
    )
    this.name = 'MobileMediaLinkExpiredError'
  }
}

export class MobileMediaEmptyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MobileMediaEmptyError'
  }
}

// A stale grant met mid-download means the bytes moved (retryable); otherwise a grant refusal that survived renewal means the link is dead.
export function throwOnTerminalArtifactGrantRefusal(
  isArtifact: boolean,
  reply: RpcResponse,
  staleMeansChanged: boolean
): void {
  if (!isArtifact || reply.ok) {
    return
  }
  const text = `${reply.error.code} ${reply.error.message}`
  if (!isTerminalArtifactGrantError(text)) {
    return
  }
  throw staleMeansChanged && text.toLowerCase().includes('terminal_file_grant_stale')
    ? new MobileMediaChangedError()
    : new MobileMediaLinkExpiredError()
}

export type TerminalHistorySeedTransferManifest = {
  chunkCount: number
  codeUnits: number
  sha256: string
}

export type CreateOrAttachHistorySeedPayload = {
  historySeed?: string
  historySeedTransferId?: string
  /** Older daemons ignore this and use the seed’s legacy cursor suffix. */
  historySeedAfterContent?: true
}

type StartHistorySeedTransferRequest = {
  id: string
  type: 'startHistorySeedTransfer'
  payload: TerminalHistorySeedTransferManifest
}

type AppendHistorySeedTransferRequest = {
  id: string
  type: 'appendHistorySeedTransfer'
  payload: {
    transferId: string
    index: number
    data: string
  }
}

type FinishHistorySeedTransferRequest = {
  id: string
  type: 'finishHistorySeedTransfer'
  payload: { transferId: string }
}

type AbortHistorySeedTransferRequest = {
  id: string
  type: 'abortHistorySeedTransfer'
  payload: { transferId: string }
}

export type TerminalHistorySeedTransferRequest =
  | StartHistorySeedTransferRequest
  | AppendHistorySeedTransferRequest
  | FinishHistorySeedTransferRequest
  | AbortHistorySeedTransferRequest

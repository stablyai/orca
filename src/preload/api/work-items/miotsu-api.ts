import type {
  MiotsuConnectArgs,
  MiotsuConnectResult,
  MiotsuDisconnectResult,
  MiotsuSelectionArgs,
  MiotsuStatusArgs,
  MiotsuStatusResult,
  MiotsuVerifyResult
} from '../../../shared/miotsu/miotsu-credential-types'

export type MiotsuApi = {
  connect: (args: MiotsuConnectArgs) => Promise<MiotsuConnectResult>
  status: (args?: MiotsuStatusArgs) => Promise<MiotsuStatusResult>
  disconnect: (args?: MiotsuSelectionArgs) => Promise<MiotsuDisconnectResult>
  verify: (args?: MiotsuSelectionArgs) => Promise<MiotsuVerifyResult>
}

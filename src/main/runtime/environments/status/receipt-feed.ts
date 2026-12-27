import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
export const receiptFeed: {
  status?: (s: RuntimeHostStatusSnapshot) => void
  finished?: (env: string) => void
} = {}

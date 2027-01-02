import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** Neither part holds a line break. */
export const paletteChatId = (hostId: ExecutionHostId, id: string): string => `${hostId}\n${id}`

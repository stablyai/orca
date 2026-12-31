import type { IpcHandleRegistrar } from '../lazy-ipc-group'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export function registerCursorAccountHandlers(
  rateLimits: Pick<RateLimitService, 'getCursorAccountStatus'>,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('cursorAccounts:getStatus', () => rateLimits.getCursorAccountStatus())
}

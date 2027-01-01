import type { WslMoveWindowCase } from '#shared/wsl-move/wsl-move-window-case'
import { WSL_MOVE_WINDOW_UNAVAILABLE } from './wsl-move-orchestrator-failures'

export class WslMoveWindowUnavailableError extends Error {
  constructor(readonly windowCase: WslMoveWindowCase) {
    super(WSL_MOVE_WINDOW_UNAVAILABLE)
  }
}

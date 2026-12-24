import type { AcpDialect } from './acp-dialect'
import { zcodeAcpBridge } from '../../zcode/zcode-acp-bridge'

export const ZCODE_ACP_DIALECT: AcpDialect = {
  bridge: zcodeAcpBridge,
  probesModelEfforts: 'eager'
}

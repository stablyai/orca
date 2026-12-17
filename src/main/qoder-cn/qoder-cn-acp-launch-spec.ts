import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { createQoderLaunchSpec } from '../qoder/qoder-acp-launch-spec-factory'

export const QODER_CN_LAUNCH_SPEC: AcpLaunchSpec = createQoderLaunchSpec({
  agent: 'qoder-cn',
  command: 'qoderclicn',
  configDirName: '.qoder-cn',
  configDirEnv: 'QODERCN_CONFIG_DIR'
})

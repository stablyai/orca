import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag, getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { AndroidReverseParams } from '../../shared/rpc-contract/emulator/android-reverse-params'
export const emulatorReverse: CommandHandler = async ({ client, flags, json }) => {
  const device = getRequiredStringFlag(flags, 'device')
  for (const flag of ['device-port', 'host-port']) {
    if (flags.has(flag)) {
      getRequiredStringFlag(flags, flag)
    }
  }
  const devicePort = getOptionalPositiveIntegerFlag(flags, 'device-port')
  const hostPort = getOptionalPositiveIntegerFlag(flags, 'host-port')
  const remove = flags.get('remove') === true
  const action = remove
    ? 'remove'
    : devicePort === undefined && hostPort === undefined
      ? 'list'
      : 'add'
  const args = AndroidReverseParams.safeParse({
    action,
    device,
    ...(devicePort !== undefined ? { devicePort } : {}),
    ...(hostPort !== undefined ? { hostPort } : {})
  })
  if (!args.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use both TCP ports (1–65535) to add, --device-port with --remove to remove, or neither to list.'
    )
  }
  const result = await client.call('emulator.androidReverse', args.data)
  printResult(result, json, (r) => JSON.stringify(r, null, 2))
}

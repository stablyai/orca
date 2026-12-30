import type { RpcResultByMethod } from '../../../../src/shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '../../../../src/shared/rpc-contract/rpc-send-params'
import type {
  ParamsThen,
  TypedReplyMethod
} from '../../../../src/shared/rpc-contract/rpc-typed-call'

/** A step list names its method only as a `string`; its reply is then unknown. */
type MobileGitMethod<Method extends string> = Method &
  (string extends Method ? unknown : TypedReplyMethod)

type MobileGitParams<Method extends string> = Method extends TypedReplyMethod
  ? MissingWhenEmpty<Omit<RpcSendParams<Method>, 'worktree'>>
  : Record<string, unknown> | undefined

type MissingWhenEmpty<Params> = Record<never, never> extends Params ? Params | undefined : Params

export type MobileGitReply<Method extends string> = Method extends keyof RpcResultByMethod
  ? RpcResultByMethod[Method]
  : unknown

/** A git call on the screen's own worktree, which it adds to the params. */
export type SendMobileGitRequest = <Method extends string>(
  method: MobileGitMethod<Method>,
  ...rest: ParamsThen<MobileGitParams<Method>>
) => Promise<MobileGitReply<Method>>

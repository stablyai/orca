import type { ESTree } from 'vite'

type Argument = ESTree.Node | null | undefined
export type Invocation = {
  target: Value
  receiver: Argument
  args: Argument[]
  bound: boolean
}
type Fields = {
  original?: Value
  fields?: Map<string, { values: Value[]; optional: boolean }>
}
export type Value =
  | string
  | undefined
  | (ESTree.Node & Fields)
  | { type: 'Text' | 'URL'; value: string }
  | ({ type: 'List'; elements: Argument[] } & Fields)
  | { type: 'Loader'; base: string; method: 'require' | 'resolve' }
  | { type: 'Bound'; call: Invocation }

export function unwrap(input: Argument) {
  let node = input
  while (
    node?.type === 'ChainExpression' ||
    node?.type === 'ParenthesizedExpression' ||
    node?.type === 'TSAsExpression' ||
    node?.type === 'TSInstantiationExpression' ||
    node?.type === 'TSNonNullExpression' ||
    node?.type === 'TSSatisfiesExpression' ||
    node?.type === 'TSTypeAssertion'
  ) {
    node = node.expression
  }
  return node
}

export function createInvocations(
  values: (node: Argument) => Value[],
  key: (node: ESTree.MemberExpression) => string | undefined
) {
  function elements(node: Argument): Argument[] {
    for (const item of values(node)) {
      if (typeof item !== 'string' && item?.type === 'List') {
        return item.elements
      }
    }
    return []
  }

  function expand(args: readonly Argument[]): Argument[] {
    return args.flatMap((arg) => (arg?.type === 'SpreadElement' ? elements(arg.argument) : [arg]))
  }

  function withBoundArgs(
    target: Value,
    receiver: Argument,
    args: Argument[],
    bound = false
  ): Invocation {
    if (typeof target !== 'string' && target?.type === 'Bound') {
      const call = target.call
      return { ...call, args: [...call.args, ...args], bound }
    }
    return { target, receiver, args, bound }
  }

  function invocations(node: ESTree.CallExpression): Invocation[] {
    const callee = unwrap(node.callee)
    const args = expand(node.arguments)
    const object = callee?.type === 'MemberExpression' ? callee.object : undefined
    const method = callee?.type === 'MemberExpression' ? key(callee) : undefined
    const indirect =
      method === 'bind' ||
      method === 'call' ||
      (method === 'apply' && !values(object).includes('Reflect'))
    return values(indirect ? object : callee).flatMap((fn) => {
      const call = indirect
        ? withBoundArgs(
            fn,
            args[0],
            method === 'apply' ? elements(args[1]) : args.slice(1),
            method === 'bind'
          )
        : withBoundArgs(fn, object, args)
      if (call.target === 'Reflect.apply' && !call.bound) {
        const [target, receiver, list] = call.args
        return values(target).map((item) => withBoundArgs(item, receiver, elements(list)))
      }
      return [call]
    })
  }

  return { expand, invocations }
}

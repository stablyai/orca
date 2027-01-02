/** A domain's part of RpcResultByMethod. */
export function isReplyMap(file) {
  return /^src\/shared\/rpc-contract\/.*-rpc-results\.ts$/.test(file)
}

/** Methods with a reply in RpcResultByMethod, from the text of its maps. */
export function replyMapMethods(texts) {
  return new Set(
    texts.flatMap((text) =>
      [...text.matchAll(/^ {2}'(\w+\.[\w.]+)'/gm)].map(([, method]) => method)
    )
  )
}

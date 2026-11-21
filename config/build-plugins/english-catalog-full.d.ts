declare module '*.json?entries' {
  const entries: readonly (readonly [path: string, value: string])[]
  export default entries
}

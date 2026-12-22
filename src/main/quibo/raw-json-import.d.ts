// electron-vite/node types ?asset but not ?raw.
declare module '*.json?raw' {
  const text: string
  export default text
}

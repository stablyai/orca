// The two modules the bundler takes from the checkout under test.
declare module 'arm:cli-main' {
  export { runCliMain } from '../cli-main'
}
declare module 'arm:skill-guide-get' {
  export { SKILL_GUIDE_GET_HANDLER } from '../skills/skill-guide-get'
}

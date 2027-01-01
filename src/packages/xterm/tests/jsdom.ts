import { Window } from 'happy-dom'

/** The part of jsdom xterm's tests use, on the DOM Orca's own tests already install. */
export class JSDOM {
  readonly window: Window

  constructor(html = '') {
    this.window = new Window()
    this.window.document.write(html)
  }
}

export default { JSDOM }

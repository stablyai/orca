import type { BrowserMouseModifier } from '../../../../shared/rpc-contract/browser/browser-params'
import {
  BROWSER_MOUSE_BUTTONS,
  type BrowserMouseButton
} from '../../../../shared/browser/browser-mouse-buttons'
import { BrowserError } from '../../browser-error'
export type { BrowserMouseModifier }

type CdpMouseButton = 'left' | 'middle' | 'right'

export type CdpPointerButton = BrowserMouseButton

const CDP_POINTER_BUTTON_MASKS = {
  left: 1,
  right: 2,
  middle: 4,
  back: 8,
  forward: 16
} as const satisfies Record<CdpPointerButton, number>

type BrowserClickPoint = {
  x: number
  y: number
  adjusted: boolean
  handled: boolean
}

export function normalizeCdpMouseButton(button?: string): CdpMouseButton {
  return button === 'middle' || button === 'right' ? button : 'left'
}

export function normalizeCdpPointerButton(button?: string): CdpPointerButton {
  return button === 'back' || button === 'forward' ? button : normalizeCdpMouseButton(button)
}

export function cdpPointerButtonMask(button: CdpPointerButton): number {
  return CDP_POINTER_BUTTON_MASKS[button]
}

export function cdpPointerButtonFromMask(buttons: number): CdpPointerButton | 'none' {
  for (const button of BROWSER_MOUSE_BUTTONS) {
    if ((buttons & CDP_POINTER_BUTTON_MASKS[button]) !== 0) {
      return button
    }
  }
  return 'none'
}

export function cdpMouseModifierMask(modifiers: BrowserMouseModifier[] | undefined): number {
  if (!modifiers || modifiers.length === 0) {
    return 0
  }
  let mask = 0
  for (const modifier of modifiers) {
    if (modifier === 'alt') {
      mask |= 1
    } else if (modifier === 'ctrl') {
      mask |= 2
    } else if (modifier === 'cmd') {
      mask |= 4
    } else if (modifier === 'shift') {
      mask |= 8
    }
  }
  return mask
}

export function readClickPoint(value: unknown, fallback: BrowserClickPoint): BrowserClickPoint {
  const point = value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  const x = point?.x
  const y = point?.y
  if (
    typeof x !== 'number' ||
    !Number.isFinite(x) ||
    typeof y !== 'number' ||
    !Number.isFinite(y)
  ) {
    return fallback
  }
  return { x, y, adjusted: point?.adjusted === true, handled: point?.handled === true }
}

export function mobileTouchClickExpression(
  x: number,
  y: number,
  radius: number,
  allowDomActivation: boolean
): string {
  return `(() => {
    const inputX = ${JSON.stringify(x)};
    const inputY = ${JSON.stringify(y)};
    const radius = ${JSON.stringify(radius)};
    const allowDomActivation = ${JSON.stringify(allowDomActivation)};
    const selector = [
      'a[href]',
      'button',
      'input',
      'textarea',
      'select',
      'summary',
      'label',
      '[role="button"]',
      '[role="link"]',
      '[role="menuitem"]',
      '[role="tab"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="switch"]',
      '[onclick]',
      '[tabindex]:not([tabindex="-1"])'
    ].join(',');
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const isUsable = (el) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' &&
        style.visibility !== 'hidden' && style.pointerEvents !== 'none';
    };
    const dispatchClick = (target, clickX, clickY) => {
      try {
        if (typeof target.focus === 'function') {
          target.focus({ preventScroll: true });
        }
      } catch {
        try { target.focus(); } catch {}
      }
      if (typeof target.click === 'function') {
        target.click();
        return true;
      }
      const init = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: clickX,
        clientY: clickY,
        screenX: clickX,
        screenY: clickY,
        button: 0,
        buttons: 1
      };
      try {
        if (typeof PointerEvent === 'function') {
          target.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'touch', pointerId: 1 }));
          target.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerType: 'touch', pointerId: 1 }));
        }
      } catch {}
      target.dispatchEvent(new MouseEvent('mousedown', init));
      target.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      target.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
      return true;
    };
    const clickableFor = (el) => {
      for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
        if (node.matches(selector)) return node;
        if (window.getComputedStyle(node).cursor === 'pointer') return node;
      }
      return null;
    };
    const offsets = [[0, 0]];
    for (const distance of [radius * 0.45, radius, radius * 1.35]) {
      for (const angle of [0, Math.PI / 4, Math.PI / 2, Math.PI * 3 / 4, Math.PI,
        Math.PI * 5 / 4, Math.PI * 3 / 2, Math.PI * 7 / 4]) {
        offsets.push([Math.cos(angle) * distance, Math.sin(angle) * distance]);
      }
    }
    let best = null;
    for (const [dx, dy] of offsets) {
      const px = inputX + dx;
      const py = inputY + dy;
      if (px < 0 || py < 0 || px > window.innerWidth || py > window.innerHeight) continue;
      // Only the topmost hit counts, so a control covered by an overlay never steals the tap.
      const hit = document.elementFromPoint(px, py);
      const target = hit && clickableFor(hit);
      if (!target || !isUsable(target)) continue;
      const rect = target.getBoundingClientRect();
      const clickX = clamp(inputX, rect.left + 1, rect.right - 1);
      const clickY = clamp(inputY, rect.top + 1, rect.bottom - 1);
      const score = Math.hypot(clickX - inputX, clickY - inputY) + Math.hypot(dx, dy) * 0.25;
      if (!best || score < best.score) best = { score, x: clickX, y: clickY, target };
      // Exact direct hit at [0, 0] has score 0 and cannot be beaten by any ring offset.
      if (score === 0) break;
    }
    if (best && allowDomActivation && dispatchClick(best.target, best.x, best.y)) {
      return { x: best.x, y: best.y, adjusted: true, handled: true };
    }
    if (best) {
      return { x: best.x, y: best.y, adjusted: true, handled: false };
    }
    return { x: inputX, y: inputY, adjusted: false, handled: false };
  })()`
}

/**
 * `send` must be the page's CDP chokepoint (sendGuestCdpCommand): the tap's gesture-carrying
 * script can follow a link, so it marks the page as it is sent.
 */
export async function resolveMobileTouchClickPoint(
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  x: number,
  y: number,
  radius: number | undefined,
  allowDomActivation: boolean
): Promise<BrowserClickPoint> {
  const fallback = { x, y, adjusted: false, handled: false }
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
    return fallback
  }
  try {
    const result = await send('Runtime.evaluate', {
      expression: mobileTouchClickExpression(x, y, radius, allowDomActivation),
      // A tap is the user's gesture; without it Chromium silently refuses the file picker it opens.
      userGesture: true,
      returnByValue: true,
      silent: true
    })
    const raw = result && typeof result === 'object' ? (result as Record<string, unknown>) : null
    const evaluated = raw?.result && typeof raw.result === 'object' ? raw.result : null
    return readClickPoint((evaluated as Record<string, unknown> | null)?.value, fallback)
  } catch (error) {
    // Lost access aborts the click: the tap may already have activated the page, so a fallback
    // CDP click could click it twice. Only a failed script run falls back.
    if (error instanceof BrowserError) {
      throw error
    }
    return fallback
  }
}

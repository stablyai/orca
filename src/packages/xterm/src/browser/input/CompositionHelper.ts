/// <reference lib="es2022.intl" />
/**
 * Copyright (c) 2016 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { IRenderService, IThemeService } from '../services/Services';
import { IBufferService, ICoreService, IOptionsService, IUnicodeService } from '../../common/services/Services';
import { WidthCache, WidthCacheFontVariantCanvas } from '../renderer/dom/WidthCache';
import { addDisposableListener } from '../Dom';
import { combinedDisposable, Disposable } from '../../common/Lifecycle';
import { channels, color } from '../../common/Color';
import { C0 } from '../../common/data/EscapeSequences';
import { CellData } from '../../common/buffer/CellData';
import { Attributes, FgFlags, UnderlineStyle, WHITESPACE_CELL_CHAR } from '../../common/buffer/Constants';
import { IBufferLine, ICellData } from '../../common/buffer/Types';
import { treatGlyphAsBackgroundColor } from '../renderer/shared/RendererUtils';
import { IColor, IDisposable } from '../../common/Types';

interface IPosition {
  start: number;
  end: number;
}

/** Adjacent tail cells that render alike; `style` is '' when the view's own styling suffices. */
interface ITailRun {
  text: string;
  style: string;
}

/** Bounds the elements a tail repaint lays out; the cells past it join one unstyled run. */
const MAX_TAIL_RUNS = 64;
const MAX_TAIL_WIDTH_CACHE_LOOKUPS = 256;
const VERTICAL_BORDER_CHARS = new Set(['│', '┃', '║', '┆', '┇', '┊', '┋']);
const WIDE_WHITESPACE_GAP = 4;

const UNDERLINE_STYLES: { [style: number]: string } = {
  [UnderlineStyle.DOUBLE]: 'double',
  [UnderlineStyle.CURLY]: 'wavy',
  [UnderlineStyle.DOTTED]: 'dotted',
  [UnderlineStyle.DASHED]: 'dashed'
};

interface IPendingComposition {
  transactionId: number;
  finalizerTimer?: ReturnType<typeof setTimeout>;
  lifecycleSettled: boolean;
  sessionEnded: boolean;
  position: IPosition;
  suffix: string;
  dataAlreadySent: string;
  compositionData: string;
  endData: string;
  inputData: string;
  keypressData: string;
  keypressMayOverlapComposition: boolean;
  expectsPostCompositionInput: boolean;
  nextCompositionStart?: number;
}

const XTERM_COMPOSITION_SESSION_START_EVENT = 'xterm-composition-session-start';
const XTERM_COMPOSITION_SESSION_END_EVENT = 'xterm-composition-session-end';
const XTERM_COMPOSITION_TRANSACTION_ACCEPTED_EVENT =
  'xterm-composition-transaction-accepted';
/**
 * Encapsulates the logic for handling compositionstart, compositionupdate and compositionend
 * events, displaying the in-progress composition to the UI and forwarding the final composition
 * to the handler.
 */
export class CompositionHelper {
  /**
   * Whether input composition is currently happening, eg. via a mobile keyboard, speech input or
   * IME. This variable determines whether the compositionText should be displayed on the UI.
   */
  private _isComposing: boolean;
  public get isComposing(): boolean { return this._isComposing; }
  public get hasPendingCompositionFinalization(): boolean {
    return this._pendingComposition !== undefined;
  }
  public get _isSendingComposition(): boolean {
    return this.hasPendingCompositionFinalization;
  }
  public get _pendingKeypressData(): string {
    return this._pendingComposition?.keypressData ?? '';
  }

  /**
   * The position within the input textarea's value of the current composition.
   */
  private _compositionPosition: IPosition;

  /**
   * Text that existed after the composing range when composition started.
   * This is used to avoid treating existing trailing text as new input.
   */
  private _compositionSuffix: string;

  /**
   * Data already sent due to keydown event.
   */
  private _dataAlreadySent: string;

  private _pendingComposition?: IPendingComposition;

  private _isAwaitingCompositionEnd: boolean;

  private _compositionInputData: string;

  private _lastCompositionData: string;

  private _compositionStartValue: string;

  private _compositionStartSelection: IPosition;

  private _compositionHasObservedProgress: boolean;

  private _canceledKey?: Pick<KeyboardEvent, 'code' | 'timeStamp'>;

  /**
   * The pending textarea change timer, if any.
   */
  private _textareaChangeTimer?: number;

  /**
   * Whether the IME consumed the last keydown and still owes the commit it produced. Nothing is
   * forwarded for such a keydown, so the commit is claimed by whichever observes it first.
   */
  private _imeKeydownAwaitingCommit: boolean;

  /**
   * Identifies the composition transaction that owns deferred work.
   */
  private _compositionTransactionId: number;

  /**
   * Timers that still own deferred composition state.
   */
  private _compositionTimers: Set<ReturnType<typeof setTimeout>>;

  private _compositionPositionTimer?: ReturnType<typeof setTimeout>;

  private _compositionViewTimer?: ReturnType<typeof setTimeout>;

  private _compositionEndTimer?: ReturnType<typeof setTimeout>;

  private _preeditRenderer?: CompositionPreeditRenderer;

  /** The preedit's own span, used to anchor the native candidate window. */
  private _compositionPreedit?: HTMLElement;

  private _compositionSelection?: IPosition;

  /** The IME's insertion point within the preedit, unset while it sits at the end. */
  private _compositionCaretOffset?: number;

  /** The rendered row tail, set only while the cursor sits mid-line. */
  private _compositionRemainder?: HTMLElement;

  private _compositionRemainderRuns: ITailRun[] = [];

  /** One span per entry of `_compositionRemainderRuns`, reused across rebuilds. */
  private _compositionRemainderSpans: HTMLElement[] = [];

  /** Column of a fixed alternate-buffer boundary (border/sidebar) right of the remainder. */
  private _compositionBoundaryCol?: number;

  private readonly _tailCell = new CellData();

  private _tailWidthCache?: WidthCache;

  private _tailWidthCacheLookups = 0;

  /**
   * The cursor cell and the tail cells the view was last built from, four words per cell, so a
   * render that changed none of them, nor any style input, skips the rebuild.
   */
  private _tailKey = new Uint32Array(0);

  private _tailKeyCombined: string[] = [];

  private _tailKeyStart = -1;

  private _tailKeyEnd = -1;

  private _tailKeyCellWidth = 0;

  private _tailKeyHasPreedit = false;

  private _tailKeyIsAltBuffer = false;

  private _tailKeyPrevBg = 0;

  /** Exclusive end column of the cells that can affect the cached alternate-buffer remainder. */
  private _tailKeyScanEnd?: number;

  /** Cleared when the view is reset or a theme or option the view is drawn with changes. */
  private _tailKeyValid = false;

  private _viewBackground?: IColor;

  private _viewForeground?: IColor;

  private _caretColor?: IColor;

  private readonly _styleListeners: IDisposable;

  /** The insertion caret painted above the renderer cursor the composition view covers. */
  private _compositionCaret?: HTMLElement;

  // Keep the six-argument form callable: upstream's own CompositionHelper.test.ts constructs
  // this class directly, and `.npmignore` strips src/**/*.test.ts from the published tarball, so
  // the shipped patch has no hunk that could update that call. Dropping this overload fails the
  // upstream build with TS2554. The theme service is therefore optional, and every color read
  // below keeps the stock fallback that path needs.
  constructor(
    textarea: HTMLTextAreaElement,
    compositionView: HTMLElement,
    bufferService: IBufferService,
    optionsService: IOptionsService,
    coreService: ICoreService,
    renderService: IRenderService
  );
  constructor(
    private readonly _textarea: HTMLTextAreaElement,
    private readonly _compositionView: HTMLElement,
    @IBufferService private readonly _bufferService: IBufferService,
    @IOptionsService private readonly _optionsService: IOptionsService,
    @ICoreService private readonly _coreService: ICoreService,
    @IRenderService private readonly _renderService: IRenderService,
    @IThemeService private readonly _themeService?: IThemeService,
    @IUnicodeService private readonly _unicodeService?: IUnicodeService
  ) {
    this._isComposing = false;
    this._isAwaitingCompositionEnd = false;
    this._compositionPosition = { start: 0, end: 0 };
    this._compositionSuffix = '';
    this._dataAlreadySent = '';
    this._compositionInputData = '';
    this._lastCompositionData = '';
    this._compositionStartValue = '';
    this._compositionStartSelection = { start: 0, end: 0 };
    this._compositionHasObservedProgress = false;
    this._compositionTransactionId = 0;
    this._compositionTimers = new Set();
    this._imeKeydownAwaitingCommit = false;
    const restyle = (): void => {
      this._tailKeyValid = false;
      this.updateCompositionElements(true);
    };
    this._styleListeners = combinedDisposable(
      this._optionsService.onMultipleOptionChange([
        'drawBoldTextInBrightColors',
        'fontFamily',
        'fontSize',
        'fontWeight',
        'fontWeightBold',
        'minimumContrastRatio'
      ], restyle),
      ...this._themeService ? [this._themeService.onChangeColors(restyle)] : []
    );
  }

  /**
   * Handles the compositionstart event, activating the composition view.
   */
  public compositionstart(): void {
    this._cancelDeferredTimer(this._compositionPositionTimer);
    this._compositionPositionTimer = undefined;
    this._cancelDeferredTimer(this._compositionViewTimer);
    this._compositionViewTimer = undefined;
    this._cancelDeferredTimer(this._compositionEndTimer);
    this._compositionEndTimer = undefined;
    if (this._textareaChangeTimer !== undefined) {
      clearTimeout(this._textareaChangeTimer);
      this._textareaChangeTimer = undefined;
    }
    // It's important to use the selection here instead of textarea length to avoid conflicts with
    // screen reader mode
    const start = this._textarea.selectionStart ?? this._textarea.value.length;
    const end = this._textarea.selectionEnd ?? start;
    this._compositionPosition.start = Math.min(start, end);
    this._compositionPosition.end = Math.max(start, end);
    this._compositionStartValue = this._textarea.value;
    this._compositionStartSelection = { start, end };
    this._compositionHasObservedProgress = false;
    // A real session owns everything it commits, so no keydown is left owing one.
    this._imeKeydownAwaitingCommit = false;
    if (this._pendingComposition) {
      this._pendingComposition.nextCompositionStart = this._compositionPosition.start;
    }
    this._compositionTransactionId++;
    this._isComposing = true;
    this._isAwaitingCompositionEnd = true;
    this._compositionSuffix = this._textarea.value.substring(this._compositionPosition.end);
    this._resetCompositionView();
    this._dataAlreadySent = '';
    this._compositionInputData = '';
    this._lastCompositionData = '';
    this._compositionView.classList.add('active');
    this._dispatchCompositionSessionEvent(new CustomEvent(XTERM_COMPOSITION_SESSION_START_EVENT, {
      bubbles: true,
      detail: { id: this._compositionTransactionId }
    }));
  }

  /**
   * Handles the compositionupdate event, updating the composition view.
   * @param ev The event.
   */
  public compositionupdate(ev: Pick<CompositionEvent, 'data'>): void {
    if (ev.data && !this._isComposing) {
      this.compositionstart();
    }
    this._cancelDeferredTimer(this._compositionEndTimer);
    this._compositionEndTimer = undefined;
    this._compositionHasObservedProgress ||= this._hasCompositionProgress();
    if (ev.data?.length > 0) {
      this._lastCompositionData = ev.data;
    }
    this._renderCompositionView(ev.data ?? '');
    // Some IMEs resume without compositionstart; keep that inferred transaction visible until
    // compositionend settles it. An empty update hides the overlay without ending the transaction.
    this._compositionView.classList.toggle('active', Boolean(ev.data));
    this.updateCompositionElements();
    const transactionId = this._compositionTransactionId;
    this._cancelDeferredTimer(this._compositionPositionTimer);
    this._compositionPositionTimer = this._defer(() => {
      if (this._isComposing && this._compositionTransactionId === transactionId) {
        this._compositionHasObservedProgress ||= this._hasCompositionProgress();
        const end = this._textarea.selectionEnd ?? this._textarea.value.length;
        this._compositionPosition.end = Math.max(this._compositionPosition.start, end);
      }
    });
  }

  /**
   * Handles the compositionend event, hiding the composition view and sending the composition to
   * the handler.
   */
  public compositionend(ev?: Pick<CompositionEvent, 'data'>): boolean {
    if (!this._isAwaitingCompositionEnd) {
      return false;
    }
    if (!this._isComposing) {
      const pending = this._pendingComposition;
      if (pending?.transactionId === this._compositionTransactionId) {
        pending.endData = ev?.data ?? '';
        this._updatePostCompositionInputExpectation(pending);
      }
      return false;
    }
    const endData = ev?.data ?? '';
    this._compositionHasObservedProgress ||= this._hasCompositionProgress();
    if (!this._compositionEndBelongsToCurrentTransaction(endData)) {
      const pending = this._pendingComposition;
      if (pending && pending.transactionId !== this._compositionTransactionId) {
        this._sendPendingComposition(pending);
      }
      this._deferCompositionEnd(endData);
      return false;
    }
    this._cancelDeferredTimer(this._compositionEndTimer);
    this._compositionEndTimer = undefined;
    this._finalizeComposition(true, endData);
    return true;
  }

  public blur(): void {
    this._cancelDeferredTimer(this._compositionEndTimer);
    this._compositionEndTimer = undefined;
    if (this._isComposing) {
      const end = this._textarea.selectionEnd ?? this._textarea.value.length;
      this._compositionPosition.end = Math.max(this._compositionPosition.start, end);
    }
    if (this._isComposing || this.hasPendingCompositionFinalization) {
      this._finalizeComposition(false);
    }
  }

  public dispose(): void {
    if (this._textareaChangeTimer !== undefined) {
      clearTimeout(this._textareaChangeTimer);
      this._textareaChangeTimer = undefined;
    }
    for (const timer of this._compositionTimers) {
      clearTimeout(timer);
    }
    this._compositionTimers.clear();
    this._compositionPositionTimer = undefined;
    this._compositionViewTimer = undefined;
    this._compositionEndTimer = undefined;
    this._pendingComposition = undefined;
    this._isAwaitingCompositionEnd = false;
    this._isComposing = false;
    this._compositionTransactionId++;
    this._compositionView.classList.remove('active');
    this._resetCompositionView();
    this._preeditRenderer?.dispose();
    this._preeditRenderer = undefined;
    this._tailWidthCache?.dispose();
    this._tailWidthCache = undefined;
    this._styleListeners.dispose();
  }

  /**
   * Handles the keydown event, routing any necessary events to the CompositionHelper functions.
   * @param ev The keydown event.
   * @returns Whether the Terminal should continue processing the keydown event.
   */
  public keydown(ev: KeyboardEvent): boolean {
    if (this._canceledKey?.code === ev.code && this._canceledKey.timeStamp === ev.timeStamp) {
      this._canceledKey = undefined;
      return false;
    }
    // An ended session's commit is accepted; only the Escape that ended it (macOS reports that
    // keydown after compositionend, still composing) cancels it.
    if (
      ev.key === 'Escape' &&
      (this._isComposing ||
        (this.hasPendingCompositionFinalization && (ev.isComposing || ev.keyCode === 229)))
    ) {
      this._canceledKey = { code: ev.code, timeStamp: ev.timeStamp };
      this._cancelComposition();
      return false;
    }
    if (this._isComposing || this.hasPendingCompositionFinalization) {
      // A key the IME swallows can also empty the preedit — backspacing over the last radical of a
      // Cangjie composition — and some IMEs report that with no composition event at all.
      this._deferPreeditResync(this._composedRegionLength() > 0);
      if (ev.keyCode === 20 || ev.keyCode === 229) {
        // 20 is CapsLock, 229 is Enter
        // Continue composing if the keyCode is the "composition character"
        if (ev.keyCode === 229 && !this._isComposing) {
          // The ended session's commit is already in the textarea unless it still awaits its echo,
          // so this key owes its own commit if the finalizer runs before that text arrives.
          this._imeKeydownAwaitingCommit = !this._pendingComposition?.expectsPostCompositionInput;
        }
        return false;
      }
      if (ev.keyCode === 16 || ev.keyCode === 17 || ev.keyCode === 18) {
        // Continue composing if the keyCode is a modifier key
        return false;
      }
      // Finish composition immediately. This is mainly here for the case where enter is
      // pressed and the handler needs to be triggered before the command is executed.
      this._finalizeComposition(false);
    }

    // Nothing is forwarded for a keydown the IME consumed, so it is left owing its commit; any
    // other keydown either forwards its own text or produces none, and clears the debt.
    this._imeKeydownAwaitingCommit = ev.keyCode === 229;

    if (ev.keyCode === 229) {
      // If the "composition character" is used but gets to this point it means a non-composition
      // character (eg. numbers and punctuation) was pressed when the IME was active.
      this._handleAnyTextareaChanges();
      return false;
    }

    return true;
  }

  /**
   * Defers keypress text while a composition finalizer is pending so all input is emitted once
   * after reconciliation with the final textarea candidate.
   */
  public keypress(text: string): boolean {
    // Every path below sends this key's text, so its keydown no longer owes a commit.
    this._imeKeydownAwaitingCommit = false;
    const pending = this._pendingComposition;
    if (!pending) {
      return false;
    }
    if (pending.keypressMayOverlapComposition) {
      pending.keypressData += text;
      return true;
    }
    if (pending.expectsPostCompositionInput && pending.keypressData.length === 0) {
      pending.keypressData = text;
      return true;
    }
    this._sendPendingComposition(pending);
    return false;
  }

  public input(text: string): boolean {
    if (this._isComposing) {
      this._compositionHasObservedProgress ||= this._hasCompositionProgress();
      this._compositionInputData += text;
      return true;
    }
    const pending = this._pendingComposition;
    if (!pending) {
      return this._claimImeKeydownCommit(text);
    }
    // The pending transaction settles this text below, so no keydown still owes it.
    this._imeKeydownAwaitingCommit = false;
    if (pending.expectsPostCompositionInput) {
      pending.inputData += text;
      pending.expectsPostCompositionInput = false;
      this._sendPendingComposition(pending);
      return true;
    }
    const repeatsPendingTextareaInput =
      text.length > 0 &&
      this._getPendingTextareaInput(pending) === text &&
      this._getPendingTextareaInput(pending, true) === text;
    this._sendPendingComposition(pending);
    if (!repeatsPendingTextareaInput) {
      this._coreService.triggerDataEvent(text, true);
    }
    return true;
  }

  /**
   * The IME's active clause is the textarea selection inside the preedit, and its insertion point
   * (moved with the arrow keys in Zhuyin or kana) a collapsed selection there.
   */
  public observeCompositionSelection(): void {
    const preedit = this._compositionPreedit;
    const text = preedit?.textContent?.slice(1, -1) ?? '';
    const start = this._compositionPosition.start;
    const selectionStart = this._textarea.selectionStart - start;
    const selectionEnd = this._textarea.selectionEnd - start;
    const inPreedit = this._textarea.value.substring(start, start + text.length) === text &&
      0 <= selectionStart && selectionStart <= selectionEnd && selectionEnd <= text.length;
    this._compositionSelection = inPreedit && selectionStart < selectionEnd
      ? { start: selectionStart, end: selectionEnd }
      : undefined;
    // An oversized preedit keeps the caret at its end: placing it there would re-lay out the whole
    // preedit, and slide it, on every move.
    this._compositionCaretOffset = inPreedit && selectionStart === selectionEnd && selectionEnd < text.length &&
      text.length <= MAX_PREEDIT_LAYOUT_WORK
      ? selectionStart
      : undefined;
    if (preedit) {
      const caretParent = this._compositionCaret?.parentNode;
      this._renderPreedit(preedit, true);
      if (this._isCaretInPreedit()) {
        // A caret inside a clipped preedit has to slide into view before the next paint.
        this.updateCompositionElements(true);
      } else if (this._compositionCaret?.parentNode !== caretParent) {
        this._styleCompositionCaret();
      }
    }
  }

  /**
   * Renders the preedit's runs and puts the caret at the IME's insertion point, or after the
   * preedit. The caret is only moved when the insertion point changed or a rebuild dropped it.
   */
  private _renderPreedit(preedit: HTMLElement, caretMoved: boolean = false): void {
    this._preeditRenderer?.render(preedit, this._compositionSelection);
    const caret = this._compositionCaret;
    if (!caret || (!caretMoved && (caret.parentNode === this._compositionView || preedit.contains(caret)))) {
      return;
    }
    const offset = this._compositionCaretOffset;
    this._preeditRenderer?.removeCaret(preedit, caret);
    if (offset === undefined || !this._preeditRenderer?.placeCaret(preedit, caret, offset)) {
      if (caret.previousSibling !== preedit) {
        preedit.after(caret);
      }
    }
  }

  private _isCaretInPreedit(): boolean {
    const caret = this._compositionCaret;
    return Boolean(caret && this._compositionPreedit?.contains(caret));
  }

  /**
   * Settles the commit a keydown the IME consumed still owes. That commit normally arrives as the
   * deferred textarea diff, but an asynchronous IME can deliver it after the diff has already run
   * and found the textarea unchanged, and with the key still down the terminal drops the input
   * event instead (#12099). Whichever path sees the commit first sends it and cancels the other, so
   * an IME that commits before the diff runs still sends once.
   */
  private _claimImeKeydownCommit(text: string): boolean {
    if (!this._imeKeydownAwaitingCommit) {
      return false;
    }
    this._imeKeydownAwaitingCommit = false;
    if (this._textareaChangeTimer !== undefined) {
      clearTimeout(this._textareaChangeTimer);
      this._textareaChangeTimer = undefined;
    }
    this._coreService.triggerDataEvent(text, true);
    return true;
  }

  /**
   * Finalizes the composition, resuming regular input actions. This is called when a composition
   * is ending.
   * @param waitForPropagation Whether to wait for events to propagate before sending
   *   the input. This should be false if a non-composition keystroke is entered before the
   *   compositionend event is triggered, such as enter, so that the composition is sent before
   *   the command is executed.
   */
  private _finalizeComposition(waitForPropagation: boolean, endData: string = ''): void {
    const wasComposing = this._isComposing;
    this._compositionView.classList.remove('active');
    // Cleared, not just hidden: a rendered tail left in the view is stale DOM the next composition
    // would have to correct before its own first update lands.
    this._resetCompositionView();
    this._isComposing = false;
    if (waitForPropagation && !wasComposing) {
      return;
    }

    if (!waitForPropagation) {
      if (this._pendingComposition) {
        this._sendPendingComposition(this._pendingComposition, true);
      }
      if (wasComposing) {
        const input = this._getCompositionInput(
          this._compositionPosition.start + this._dataAlreadySent.length,
          this._compositionSuffix
        );
        this._sendCompositionInput(this._compositionTransactionId, input);
      }
    } else {
      if (this._pendingComposition) {
        this._sendPendingComposition(this._pendingComposition);
      }
      const pending: IPendingComposition = {
        transactionId: this._compositionTransactionId,
        lifecycleSettled: false,
        sessionEnded: false,
        position: {
          start: this._compositionPosition.start,
          end: this._compositionPosition.end
        },
        suffix: this._compositionSuffix,
        dataAlreadySent: this._dataAlreadySent,
        compositionData: this._lastCompositionData,
        endData,
        inputData: this._compositionInputData,
        keypressData: '',
        keypressMayOverlapComposition:
          this._lastCompositionData.length === 0 && endData.length === 0,
        expectsPostCompositionInput: false
      };
      this._updatePostCompositionInputExpectation(pending);
      this._pendingComposition = pending;

      // Since composition* events happen before the changes take place in the textarea on most
      // browsers, use a setTimeout with 0ms time to allow the native compositionend event to
      // complete. This ensures the correct character is retrieved.
      // This solution was used because:
      // - The compositionend event's data property is unreliable, at least on Chromium
      // - The last compositionupdate event's data property does not always accurately describe
      //   the character, a counter example being Korean where an ending consonsant can move to
      //   the following character if the following input is a vowel.
      pending.finalizerTimer = this._defer(() => {
        pending.finalizerTimer = undefined;
        if (this._compositionTransactionId === pending.transactionId) {
          this._isAwaitingCompositionEnd = false;
        }
        if (this._pendingComposition === pending) {
          this._sendPendingComposition(pending, true);
        }
      });
    }
  }

  private _sendPendingComposition(
    pending: IPendingComposition,
    includeFollowingInput: boolean = false
  ): void {
    this._cancelPendingFinalizer(pending);
    if (this._pendingComposition === pending) {
      this._pendingComposition = undefined;
    }
    const textareaInput = this._getPendingTextareaInput(pending, includeFollowingInput);
    const observedInput = this._removeAlreadySentData(
      pending.inputData || pending.keypressData,
      pending.dataAlreadySent
    );
    // Why: with no textarea, end, input, or keypress evidence the composition
    // was cancelled (e.g. Backspace over the whole preedit); stale
    // compositionupdate data must not be replayed as committed text.
    const input = this._mergeTextObservations(
      textareaInput || pending.endData || (observedInput ? pending.compositionData : ''),
      observedInput,
      pending.keypressMayOverlapComposition
    );
    this._sendCompositionInput(pending.transactionId, input, !pending.sessionEnded);
    this._settlePendingComposition(pending);
  }

  private _cancelPendingFinalizer(pending: IPendingComposition): void {
    if (pending.finalizerTimer === undefined) {
      return;
    }
    clearTimeout(pending.finalizerTimer);
    this._compositionTimers.delete(pending.finalizerTimer);
    pending.finalizerTimer = undefined;
  }

  private _settlePendingComposition(pending: IPendingComposition): void {
    if (pending.lifecycleSettled) {
      return;
    }
    pending.lifecycleSettled = true;
    this._dispatchCompositionTransactionSettled();
  }

  private _mergeTextObservations(
    candidate: string,
    observed: string,
    findShortestOrder: boolean
  ): string {
    if (!observed || candidate.includes(observed)) {
      return candidate;
    }
    if (!candidate || observed.includes(candidate)) {
      return observed;
    }
    if (findShortestOrder) {
      let candidateFirstOverlap = Math.min(candidate.length, observed.length);
      while (
        candidateFirstOverlap > 0 &&
        !candidate.endsWith(observed.substring(0, candidateFirstOverlap))
      ) {
        candidateFirstOverlap--;
      }
      let observedFirstOverlap = Math.min(candidate.length, observed.length);
      while (
        observedFirstOverlap > 0 &&
        !observed.endsWith(candidate.substring(0, observedFirstOverlap))
      ) {
        observedFirstOverlap--;
      }
      return candidateFirstOverlap > observedFirstOverlap
        ? candidate + observed.substring(candidateFirstOverlap)
        : observed + candidate.substring(observedFirstOverlap);
    }
    let overlap = Math.min(candidate.length, observed.length);
    while (overlap > 0 && !candidate.endsWith(observed.substring(0, overlap))) {
      overlap--;
    }
    return candidate + observed.substring(overlap);
  }

  private _updatePostCompositionInputExpectation(pending: IPendingComposition): void {
    pending.expectsPostCompositionInput =
      (pending.endData.length > 0 || pending.compositionData.length > 0) &&
      pending.inputData.length === 0 &&
      this._getPendingTextareaInput(pending).length === 0;
  }

  private _getPendingTextareaInput(
    pending: IPendingComposition,
    includeFollowingInput: boolean = false
  ): string {
    const value = this._textarea.value;
    const start = pending.position.start + pending.dataAlreadySent.length;
    if (pending.nextCompositionStart !== undefined) {
      return value.substring(start, Math.max(start, pending.nextCompositionStart));
    }
    const suffixEnd =
      pending.suffix.length > 0 && value.endsWith(pending.suffix)
        ? value.length - pending.suffix.length
        : value.length;
    const compositionLength = (pending.endData || pending.compositionData).length;
    const observedEnd = includeFollowingInput
      ? suffixEnd
      : Math.max(pending.position.end, start + compositionLength);
    return value.substring(start, Math.max(start, Math.min(suffixEnd, observedEnd)));
  }

  private _getCompositionInput(start: number, suffix: string): string {
    const value = this._textarea.value;
    const valueEnd =
      suffix.length > 0 && value.endsWith(suffix) ? value.length - suffix.length : value.length;
    return value.substring(start, Math.max(start, valueEnd));
  }

  private _removeAlreadySentData(input: string, dataAlreadySent: string): string {
    if (dataAlreadySent.length === 0) {
      return input;
    }
    if (input.startsWith(dataAlreadySent)) {
      return input.substring(dataAlreadySent.length);
    }
    return dataAlreadySent.includes(input) ? '' : input;
  }

  private _cancelComposition(): void {
    const pending = this._pendingComposition;
    if (
      pending &&
      this._isComposing &&
      pending.transactionId !== this._compositionTransactionId
    ) {
      this._sendPendingComposition(pending);
    }
    const transactionId = this._isComposing
      ? this._compositionTransactionId
      : this._pendingComposition?.transactionId ?? 0;
    const settlesPending = pending !== undefined && this._pendingComposition === pending;
    this._pendingComposition = undefined;
    this._isAwaitingCompositionEnd = false;
    this._isComposing = false;
    this._compositionView.classList.remove('active');
    this._resetCompositionView();
    this._textarea.value =
      this._textarea.value.substring(0, this._compositionPosition.start) + this._compositionSuffix;
    this._sendCompositionInput(transactionId, '');
    if (settlesPending && pending) {
      this._settlePendingComposition(pending);
    }
  }

  private _sendCompositionInput(
    transactionId: number,
    input: string,
    dispatchSessionEnd: boolean = true
  ): void {
    let prevented = false;
    if (dispatchSessionEnd) {
      const event = new CustomEvent(XTERM_COMPOSITION_SESSION_END_EVENT, {
        bubbles: true,
        cancelable: true,
        detail: { id: transactionId, data: input }
      });
      this._dispatchCompositionSessionEvent(event);
      prevented = event.defaultPrevented;
    }
    if (input.length > 0 && !prevented) {
      this._coreService.triggerDataEvent(input, true);
    }
  }

  private _endPendingCompositionSession(pending: IPendingComposition): void {
    if (pending.sessionEnded) {
      return;
    }
    pending.sessionEnded = true;
    const input =
      this._getPendingTextareaInput(pending) ||
      pending.endData ||
      pending.compositionData;
    this._dispatchCompositionSessionEvent(new CustomEvent(
      XTERM_COMPOSITION_SESSION_END_EVENT,
      {
        bubbles: true,
        cancelable: true,
        detail: {
          id: pending.transactionId,
          data: input,
          dataPendingReconciliation: true
        }
      }
    ));
  }

  private _dispatchCompositionSessionEvent(event: CustomEvent): void {
    if (typeof this._textarea.dispatchEvent === 'function') {
      this._textarea.dispatchEvent(event);
    }
  }

  private _dispatchCompositionTransactionSettled(): void {
    this._dispatchCompositionSessionEvent(new CustomEvent(
      'xterm-composition-transaction-settled',
      { bubbles: true }
    ));
  }

  private _deferCompositionEnd(endData: string): void {
    this._cancelDeferredTimer(this._compositionEndTimer);
    const transactionId = this._compositionTransactionId;
    const timer = this._defer(() => {
      if (
        this._compositionEndTimer !== timer ||
        !this._isComposing ||
        this._compositionTransactionId !== transactionId
      ) {
        return;
      }
      this._compositionEndTimer = undefined;
      if (!this._compositionEndBelongsToCurrentTransaction(endData)) {
        if (endData.length === 0 && !this._hasCompositionProgress()) {
          this._cancelComposition();
        }
        return;
      }
      this._finalizeComposition(true, endData);
      this._dispatchCompositionSessionEvent(new CustomEvent(
        XTERM_COMPOSITION_TRANSACTION_ACCEPTED_EVENT,
        { bubbles: true }
      ));
      const pending = this._pendingComposition;
      if (pending?.transactionId === transactionId) {
        this._sendPendingComposition(pending, true);
      }
    });
    this._compositionEndTimer = timer;
  }

  /** How much of the textarea the IME currently owns; 0 means there is no preedit left. */
  private _composedRegionLength(): number {
    const end = this._textarea.value.length - this._compositionSuffix.length;
    return Math.max(0, end - this._compositionPosition.start);
  }

  /**
   * Re-derives the preedit from the textarea once the key that changed it has settled, and treats
   * a composition emptied that way as cancelled. Mirrors how native terminals clear a preedit on
   * the empty-marked-text state instead of on a specific key.
   */
  private _deferPreeditResync(hadPreedit: boolean): void {
    if (!hadPreedit || !this._isComposing) {
      return;
    }
    const transactionId = this._compositionTransactionId;
    this._defer(() => {
      if (
        this._isComposing &&
        this._compositionTransactionId === transactionId &&
        this._composedRegionLength() === 0
      ) {
        this._cancelComposition();
      }
    });
  }

  private _hasCompositionProgress(): boolean {
    const start = this._textarea.selectionStart ?? this._textarea.value.length;
    const end = this._textarea.selectionEnd ?? start;
    return this._compositionHasObservedProgress || (
      this._textarea.value !== this._compositionStartValue ||
      start !== this._compositionStartSelection.start ||
      end !== this._compositionStartSelection.end
    );
  }

  private _compositionEndBelongsToCurrentTransaction(endData: string): boolean {
    return (
      this._hasCompositionProgress() ||
      (endData.length > 0 && endData === this._lastCompositionData)
    );
  }

  private _defer(callback: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this._compositionTimers.delete(timer);
      callback();
    }, 0);
    this._compositionTimers.add(timer);
    return timer;
  }

  private _cancelDeferredTimer(timer?: ReturnType<typeof setTimeout>): void {
    if (timer === undefined) {
      return;
    }
    clearTimeout(timer);
    this._compositionTimers.delete(timer);
  }

  /**
   * Apply any changes made to the textarea after the current event chain is allowed to complete.
   * This should be called when not currently composing but a keydown event with the "composition
   * character" (229) is triggered, in order to allow non-composition text to be entered when an
   * IME is active.
   */
  private _handleAnyTextareaChanges(): void {
    if (this._textareaChangeTimer) {
      return;
    }
    const oldValue = this._textarea.value;
    this._textareaChangeTimer = window.setTimeout(() => {
      this._textareaChangeTimer = undefined;
      // Ignore if a composition has started since the timeout
      if (!this._isComposing) {
        const newValue = this._textarea.value;

        const diff = newValue.replace(oldValue, '');

        if (newValue !== oldValue) {
          this._imeKeydownAwaitingCommit = false;
        }
        this._dataAlreadySent = diff;

        if (newValue.length > oldValue.length) {
          this._coreService.triggerDataEvent(diff, true);
        } else if (newValue.length < oldValue.length) {
          this._coreService.triggerDataEvent(`${C0.DEL}`, true);
        } else if ((newValue.length === oldValue.length) && (newValue !== oldValue)) {
          this._coreService.triggerDataEvent(newValue, true);
        }

      }
    }, 0);
  }

  /**
   * Renders the preedit into the view and, when the cursor sits mid-line, the rest of the row
   * after it, so a composition reads as inserted text pushing the tail right rather than an opaque
   * box hiding the character under the cursor. Nothing reaches the pty while composing, so those
   * cells still hold their characters; only what the overlay shows changes.
   */
  private _renderCompositionView(data: string): void {
    if (!data) {
      this._resetCompositionView();
      return;
    }
    this._compositionSelection = undefined;
    this._compositionCaretOffset = undefined;
    const doc = this._compositionView.ownerDocument;
    const preedit = doc.createElement('span');
    preedit.className = 'xterm-composition-preedit';
    // Underlined so the composing text stays distinguishable from the tail it pushed right.
    preedit.style.flexShrink = '0';
    preedit.style.textDecoration = 'underline';
    preedit.textContent = `‎${data}‎`;
    const caret = doc.createElement('span');
    caret.className = 'xterm-composition-caret';
    caret.setAttribute('aria-hidden', 'true');
    // The tail is kept: updateCompositionElements rebuilds it only when its cells changed.
    this._compositionView.replaceChildren(preedit, caret, ...this._compositionRemainder ? [this._compositionRemainder] : []);
    this._compositionPreedit = preedit;
    this._compositionCaret = caret;
  }

  /**
   * Rebuilds the view's colours and the rendered tail when the cursor cell, the tail cells or a
   * style input changed since the last build. Otherwise only the cells are read and compared.
   */
  private _syncCompositionCells(): void {
    const buffer = this._bufferService.buffer;
    const line = buffer.lines.get(buffer.ybase + buffer.y);
    const start = Math.min(buffer.x, this._bufferService.cols - 1);
    // Reading cells, not translateToString, keeps this off the line string cache, whose
    // self-renewing idle-clear timer the composition path must not arm.
    const isAltBuffer = buffer === this._bufferService.buffers.alt;
    const end = line && buffer.isCursorInViewport ? line.getTrimmedLength() : 0;
    const cellWidth = this._renderService.dimensions.css.cell.width;
    if (!this._compositionCellsChanged(line, start, end, cellWidth, isAltBuffer)) {
      return;
    }
    // The preedit stands on the cursor cell, so the view takes that cell's background — a TUI
    // input box stays its own colour behind the composing text.
    const background = this._cellBackground(line && this._loadCursorCell(line, start));
    const colors = this._themeService?.colors;
    // Themed rather than the stock #000/#FFF, so the pushed tail reads as ordinary terminal text
    // and light themes keep contrast. The preedit takes the view's colour at the grid's minimum
    // contrast, floored at 3 on a TUI's own box colour, which the theme foreground was not picked
    // against.
    const minimumContrast = this._optionsService.rawOptions.minimumContrastRatio;
    const onThemeBackground = colors && background && background.rgba >>> 8 === colors.background.rgba >>> 8;
    const contrast = onThemeBackground ? minimumContrast : Math.max(3, minimumContrast);
    this._viewBackground = background;
    this._viewForeground = colors && background &&
      (color.ensureContrastRatio(background, colors.foreground, contrast) ?? colors.foreground);
    this._caretColor = colors && background &&
      (color.ensureContrastRatio(background, colors.cursor, 3) ?? colors.cursor);
    if (this._compositionPreedit) {
      if (line && start < end) {
        this._renderCompositionRemainder(this._getRowRemainder(line, start, end, cellWidth, background, isAltBuffer));
      } else {
        this._compositionBoundaryCol = undefined;
        this._tailKeyScanEnd = undefined;
        this._renderCompositionRemainder([]);
      }
    } else {
      this._tailKeyScanEnd = undefined;
    }
  }

  /** Compares the cells and style inputs a build reads with the last build's, recording them. */
  private _compositionCellsChanged(line: IBufferLine | undefined, start: number, end: number, cellWidth: number, isAltBuffer: boolean): boolean {
    const hasPreedit = this._compositionPreedit !== undefined;
    const prevBg = isAltBuffer && line && start > 0 ? line.getBg(start - 1) : 0;
    const canReuseScanEnd =
      this._tailKeyValid &&
      this._tailKeyScanEnd !== undefined &&
      isAltBuffer &&
      isAltBuffer === this._tailKeyIsAltBuffer &&
      start === this._tailKeyStart &&
      cellWidth === this._tailKeyCellWidth &&
      hasPreedit === this._tailKeyHasPreedit &&
      prevBg === this._tailKeyPrevBg;
    const checkEnd = canReuseScanEnd ? Math.min(end, this._tailKeyScanEnd!) : end;
    let changed = !this._tailKeyValid || start !== this._tailKeyStart || checkEnd !== this._tailKeyEnd ||
      cellWidth !== this._tailKeyCellWidth || hasPreedit !== this._tailKeyHasPreedit ||
      isAltBuffer !== this._tailKeyIsAltBuffer || prevBg !== this._tailKeyPrevBg;
    // Without a line there is nothing to compare, so the next call rebuilds.
    this._tailKeyValid = line !== undefined;
    this._tailKeyStart = start;
    this._tailKeyEnd = checkEnd;
    if (cellWidth !== this._tailKeyCellWidth) {
      // Cell width changes when the font loads or the zoom changes; either invalidates the widths.
      this._tailWidthCache?.clear();
      this._tailWidthCacheLookups = 0;
      this._tailKeyCellWidth = cellWidth;
    }
    this._tailKeyHasPreedit = hasPreedit;
    this._tailKeyIsAltBuffer = isAltBuffer;
    this._tailKeyPrevBg = prevBg;
    if (!line) {
      this._tailKeyScanEnd = undefined;
      return true;
    }
    const checkCount = Math.max(checkEnd, start + 1) - start;
    const fullCount = Math.max(end, start + 1) - start;
    if (this._tailKey.length < checkCount * 4) {
      this._tailKey = new Uint32Array(fullCount * 4);
      changed = true;
    }
    let key = this._tailKey;
    const cell = this._tailCell;
    let limit = checkCount;
    for (let i = 0; i < limit; i++) {
      const x = start + i;
      if (i === 0) {
        this._loadCursorCell(line, x);
      } else {
        line.loadCell(x, cell);
      }
      const ext = cell.extended.ext >>> 0;
      const k = i * 4;
      if (key[k] !== cell.content || key[k + 1] !== cell.fg || key[k + 2] !== cell.bg || key[k + 3] !== ext) {
        key[k] = cell.content;
        key[k + 1] = cell.fg;
        key[k + 2] = cell.bg;
        key[k + 3] = ext;
        changed = true;
      }
      if (cell.combinedData && this._tailKeyCombined[i] !== cell.combinedData) {
        this._tailKeyCombined[i] = cell.combinedData;
        changed = true;
      }
      if (i + 1 === limit && changed && limit < fullCount) {
        // A change inside the bounded prefix may shift or remove the boundary; record the full tail.
        if (key.length < fullCount * 4) {
          const nextKey = new Uint32Array(fullCount * 4);
          nextKey.set(key.subarray(0, limit * 4));
          this._tailKey = nextKey;
          key = nextKey;
        }
        limit = fullCount;
        this._tailKeyEnd = end;
      }
    }
    return changed;
  }

  private _renderCompositionRemainder(runs: ITailRun[]): void {
    const previous = this._compositionRemainderRuns;
    this._compositionRemainderRuns = runs;
    if (!runs.length) {
      this._compositionRemainder?.remove();
      this._compositionRemainder = undefined;
      this._compositionRemainderSpans = [];
      return;
    }
    const doc = this._compositionView.ownerDocument;
    if (!this._compositionRemainder) {
      const remainder = doc.createElement('span');
      remainder.className = 'xterm-composition-remainder';
      // Preserve padding cells before the trailing glyphs.
      remainder.style.whiteSpace = 'pre';
      remainder.style.fontKerning = 'none';
      this._compositionView.appendChild(remainder);
      this._compositionRemainder = remainder;
    }
    const remainder = this._compositionRemainder;
    // Default-colour cells keep the theme foreground, as the grid draws them, not the preedit's,
    // at the weight the glyph widths were measured at.
    remainder.style.color = this._themeService?.colors.foreground.css ?? '';
    remainder.style.fontWeight = String(this._optionsService.rawOptions.fontWeight);
    const spans = this._compositionRemainderSpans;
    for (let i = 0; i < runs.length; i++) {
      let span = spans[i];
      if (!span) {
        span = doc.createElement('span');
        remainder.appendChild(span);
        spans.push(span);
      }
      if (previous[i]?.style !== runs[i].style) {
        span.style.cssText = runs[i].style;
      }
      if (previous[i]?.text !== runs[i].text) {
        span.textContent = runs[i].text;
      }
    }
    while (spans.length > runs.length) {
      spans.pop()?.remove();
    }
  }

  /**
   * Stops the remainder before vertical box-drawing borders, alternate-buffer sidebar/gutter
   * boundaries, or a right-aligned suffix (RPROMPT) separated by a wide whitespace gap, while
   * preserving editable spaces inside mid-line text. In the alternate buffer, also returns the
   * column of any fixed boundary right of the remainder so the overlay clips before covering it.
   */
  private _findRemainderBounds(line: IBufferLine, start: number, end: number, isAltBuffer: boolean): { end: number; boundaryCol: number | undefined; scanEnd: number | undefined } {
    const cell = this._tailCell;
    const buffer = this._bufferService.buffer;
    const nextLine = buffer.lines.get(buffer.ybase + buffer.y + 1);
    const isRightAligned = end >= this._bufferService.cols - 1 && !nextLine?.isWrapped;
    const cursorBgIsolated = isAltBuffer && start > 0 && line.getBg(start) !== line.getBg(start - 1);
    let spaceRunStart = -1;
    let spaceRunBg = 0;
    let spaceCount = 0;
    let lastWideGapStart = -1;
    for (let x = start; x < end;) {
      if (x === start) {
        this._loadCursorCell(line, x);
      } else {
        line.loadCell(x, cell);
      }
      const columns = cell.getWidth() || 1;
      const chars = cell.getChars() || WHITESPACE_CELL_CHAR;
      if (VERTICAL_BORDER_CHARS.has(chars)) {
        return {
          end: spaceRunStart >= 0 ? spaceRunStart : x,
          boundaryCol: isAltBuffer ? x : undefined,
          scanEnd: isAltBuffer ? Math.min(end, x + columns) : undefined
        };
      }
      if (chars === WHITESPACE_CELL_CHAR) {
        if (spaceRunStart < 0) {
          spaceRunStart = x;
          spaceRunBg = cell.bg;
        } else if (x === start + 1 && spaceRunStart === start && cursorBgIsolated) {
          // A lone painted caret background on the cursor cell is not a gutter transition.
          spaceRunBg = cell.bg;
        } else if (isAltBuffer && cell.bg !== spaceRunBg) {
          return { end: spaceRunStart, boundaryCol: x, scanEnd: Math.min(end, x + columns) };
        }
        spaceCount += columns;
        if (isAltBuffer && spaceCount >= WIDE_WHITESPACE_GAP) {
          if (spaceRunStart <= start) {
            return { end: spaceRunStart, boundaryCol: undefined, scanEnd: Math.min(end, x + columns) };
          }
          let boundaryCol: number | undefined;
          let scanEnd: number | undefined;
          for (let probe = x + columns; probe < end;) {
            line.loadCell(probe, cell);
            const probeCols = cell.getWidth() || 1;
            const probeChars = cell.getChars() || WHITESPACE_CELL_CHAR;
            if (probeChars !== WHITESPACE_CELL_CHAR) {
              boundaryCol = probe;
              scanEnd = Math.min(end, probe + probeCols);
              break;
            }
            probe += probeCols;
          }
          return { end: spaceRunStart, boundaryCol, scanEnd };
        }
        if (isRightAligned && spaceCount >= WIDE_WHITESPACE_GAP) {
          lastWideGapStart = spaceRunStart;
        }
      } else {
        spaceRunStart = -1;
        spaceCount = 0;
      }
      x += columns;
    }
    if (isAltBuffer && spaceRunStart >= 0) {
      return { end: spaceRunStart, boundaryCol: undefined, scanEnd: undefined };
    }
    return { end: lastWideGapStart >= 0 ? lastWideGapStart : end, boundaryCol: undefined, scanEnd: undefined };
  }

  /**
   * The committed row from the cursor rightwards — what a mid-line preedit would cover — as runs
   * styled like their cells, each glyph spaced to the cells it spans so the tail stays on the grid.
   */
  private _getRowRemainder(line: IBufferLine, start: number, end: number, cellWidth: number, background: IColor | undefined, isAltBuffer: boolean): ITailRun[] {
    const { end: remainderEnd, boundaryCol, scanEnd } = this._findRemainderBounds(line, start, end, isAltBuffer);
    this._compositionBoundaryCol = remainderEnd > start ? boundaryCol : undefined;
    this._tailKeyScanEnd = scanEnd;
    if (scanEnd !== undefined && this._tailKeyEnd > scanEnd) {
      this._tailKeyEnd = scanEnd;
    }
    if (remainderEnd <= start) {
      return [];
    }
    const options = this._optionsService.rawOptions;
    const widths = this._tailWidthCache ??= new WidthCache();
    widths.setFont(options.fontFamily, options.fontSize, options.fontWeight, options.fontWeightBold);
    const cell = this._tailCell;
    const runs: ITailRun[] = [];
    let fg = -1;
    let bg = -1;
    let ext = -1;
    let spacing = NaN;
    let solid: boolean | undefined;
    let style = '';
    // The view takes the cursor cell's background, so only cells that differ paint their own.
    const viewBackground = background?.css;
    for (let x = start; x < remainderEnd;) {
      if (x === start) {
        this._loadCursorCell(line, x);
      } else {
        line.loadCell(x, cell);
      }
      const columns = cell.getWidth() || 1;
      x += columns;
      let chars = cell.getChars() || WHITESPACE_CELL_CHAR;
      if (chars === ' ' && (cell.isUnderline() || cell.isOverline())) {
        chars = '\xa0';
      }
      const open = runs[runs.length - 1];
      if (runs.length > MAX_TAIL_RUNS) {
        // Past the cap the glyphs drift off the grid, but no column of the row goes missing.
        open.text += chars;
        continue;
      }
      if (cellWidth > 0 && ++this._tailWidthCacheLookups > MAX_TAIL_WIDTH_CACHE_LOOKUPS) {
        widths.clear();
        this._tailWidthCacheLookups = 1;
      }
      const cellSpacing = cellWidth > 0
        ? columns * cellWidth - widths.get(chars, cell.isBold(), cell.isItalic())
        : 0;
      const cellSolid = treatGlyphAsBackgroundColor(cell.getCode());
      if (cell.fg !== fg || cell.bg !== bg || cell.extended.ext !== ext || cellSpacing !== spacing || cellSolid !== solid) {
        fg = cell.fg;
        bg = cell.bg;
        ext = cell.extended.ext;
        spacing = cellSpacing;
        solid = cellSolid;
        style = this._tailRunStyle(cell, cellSpacing, viewBackground);
      }
      if (open?.style === style) {
        open.text += chars;
      } else {
        runs.push({ text: chars, style: runs.length < MAX_TAIL_RUNS ? style : '' });
      }
    }
    return runs;
  }

  /** Inline CSS that draws a tail cell the way the renderer draws it in the grid. */
  private _tailRunStyle(cell: ICellData, spacing: number, viewBackground: string | undefined): string {
    const declarations: string[] = [];
    if (spacing) {
      declarations.push(`letter-spacing:${spacing}px`);
    }
    const colors = this._themeService?.colors;
    if (!colors) {
      return declarations.join(';');
    }
    const brighten = !!cell.isBold() && this._optionsService.rawOptions.drawBoldTextInBrightColors;
    let fg = cell.isInverse()
      ? this._cellColor(cell.getBgColorMode(), cell.getBgColor(), brighten) ?? color.opaque(colors.background)
      : this._cellColor(cell.getFgColorMode(), cell.getFgColor(), brighten);
    const background = this._cellBackground(cell);
    const contrastColor = background && !treatGlyphAsBackgroundColor(cell.getCode())
      ? color.ensureContrastRatio(background, fg ?? colors.foreground, this._optionsService.rawOptions.minimumContrastRatio, !!cell.isDim())
      : undefined;
    if (contrastColor) {
      // Like the grid, a contrast-adjusted dim color is drawn without the dim opacity.
      fg = contrastColor;
    } else if (cell.isDim()) {
      fg = color.multiplyOpacity(fg ?? colors.foreground, 0.5);
    }
    if (cell.isInvisible()) {
      declarations.push('color:transparent');
    } else if (fg) {
      declarations.push(`color:${fg.css}`);
    }
    if (background?.css !== viewBackground) {
      // Full height, as the DOM renderer draws cells, so the background fills the whole cell.
      declarations.push('display:inline-block', 'height:100%', 'vertical-align:top', `background-color:${background?.css}`);
    }
    if (cell.isBold()) {
      declarations.push(`font-weight:${this._optionsService.rawOptions.fontWeightBold}`);
    }
    if (cell.isItalic()) {
      declarations.push('font-style:italic');
    }
    const lines: string[] = [];
    if (cell.isUnderline()) {
      lines.push('underline');
    }
    if (cell.isOverline()) {
      lines.push('overline');
    }
    if (cell.isStrikethrough()) {
      lines.push('line-through');
    }
    if (lines.length) {
      declarations.push(`text-decoration:${lines.join(' ')} ${cell.isUnderline() && UNDERLINE_STYLES[cell.getUnderlineStyle()] || ''}`.trimEnd());
    }
    return declarations.join(';');
  }

  /**
   * Loads the cursor cell into the tail cell. A lone inverse cell there is a TUI's painted caret,
   * which the composition caret stands in for, so it loads plain: the preedit would otherwise stand
   * on a block of its own colour. An inverse field (a reverse-video prompt) keeps its colours.
   */
  private _loadCursorCell(line: IBufferLine, x: number): ICellData {
    const cell = line.loadCell(x, this._tailCell);
    const next = x + (cell.getWidth() || 1);
    const inverseNeighbor = (x > 0 && line.getFg(x - 1) & FgFlags.INVERSE) ||
      (next < line.length && line.getFg(next) & FgFlags.INVERSE);
    if (cell.isInverse() && !inverseNeighbor) {
      cell.fg &= ~FgFlags.INVERSE;
    }
    return cell;
  }

  /**
   * The cell's background as the grid paints it, with the theme background's alpha dropped: the
   * view masks the cells it draws over, so a see-through background would re-expose them.
   */
  private _cellBackground(cell: ICellData | undefined): IColor | undefined {
    const colors = this._themeService?.colors;
    if (!colors) {
      return undefined;
    }
    const background = cell?.isInverse()
      ? this._cellColor(cell.getFgColorMode(), cell.getFgColor(), false) ?? colors.foreground
      : cell && this._cellColor(cell.getBgColorMode(), cell.getBgColor(), false);
    return background ?? color.opaque(colors.background);
  }

  /** A palette or RGB cell colour, or undefined when the cell uses the default. */
  private _cellColor(mode: number, value: number, brighten: boolean): IColor | undefined {
    switch (mode) {
      case Attributes.CM_P16:
      case Attributes.CM_P256:
        return this._themeService?.colors.ansi[brighten && value < 8 ? value + 8 : value];
      case Attributes.CM_RGB:
        return channels.toColor((value >> 16) & 0xFF, (value >> 8) & 0xFF, value & 0xFF);
      default:
        return undefined;
    }
  }

  private _styleCompositionCaret(): void {
    const caret = this._compositionCaret;
    if (!caret) {
      return;
    }
    const width = Math.max(1, this._optionsService.rawOptions.cursorWidth);
    const cellHeight = this._renderService.dimensions.css.cell.height;
    caret.style.backgroundColor = this._caretColor?.css ?? '#FFF';
    caret.style.display = 'inline-block';
    caret.style.flexShrink = '0';
    caret.style.height = cellHeight + 'px';
    // Zero advance either way: at an insertion point it extends right, as a bar cursor does, and
    // after the preedit it covers the last cell's edge.
    const atInsertionPoint = this._isCaretInPreedit();
    caret.style.marginLeft = atInsertionPoint ? '' : -width + 'px';
    caret.style.marginRight = atInsertionPoint ? -width + 'px' : '';
    caret.style.verticalAlign = 'top';
    caret.style.width = width + 'px';
  }

  private _resetCompositionView(): void {
    this._preeditRenderer?.clear();
    this._compositionView.textContent = '';
    this._compositionPreedit = undefined;
    this._compositionRemainder = undefined;
    this._compositionRemainderRuns = [];
    this._compositionRemainderSpans = [];
    this._compositionBoundaryCol = undefined;
    this._compositionCaret = undefined;
    this._tailKeyValid = false;
    this._tailKeyScanEnd = undefined;
    this._tailWidthCache?.dispose();
    this._tailWidthCache = undefined;
    this._tailWidthCacheLookups = 0;
    this._compositionView.style.display = '';
    this._compositionView.style.justifyContent = '';
  }

  /**
   * Positions the composition view on top of the cursor and the textarea just below it (so the
   * IME helper dialog is positioned correctly).
   * @param dontRecurse Whether to use setTimeout to recursively trigger another update, this is
   *   necessary as the IME events across browsers are not consistently triggered.
   */
  public updateCompositionElements(dontRecurse?: boolean): void {
    // Empty updates hide the overlay without ending the inferred transaction.
    if (!this._compositionView.classList.contains('active')) {
      return;
    }

    const colors = this._themeService?.colors;
    this._compositionView.style.setProperty(
      '--xterm-composition-selection-background',
      colors?.selectionBackgroundOpaque.css ?? '#FFF'
    );
    this._compositionView.style.setProperty(
      '--xterm-composition-selection-foreground',
      colors?.selectionForeground?.css ?? colors?.foreground.css ?? '#000'
    );

    // A TUI can repaint the row under an open composition (spinners, streamed output), and this
    // already runs on every render — so keep the rendered tail current with the buffer. Comparing
    // cells adds no layout read.
    this._syncCompositionCells();

    if (this._bufferService.buffer.isCursorInViewport) {
      const cursorX = Math.min(this._bufferService.buffer.x, this._bufferService.cols - 1);

      const cellHeight = this._renderService.dimensions.css.cell.height;
      const cursorTop = this._bufferService.buffer.y * this._renderService.dimensions.css.cell.height;
      const cursorLeft = cursorX * this._renderService.dimensions.css.cell.width;

      this._compositionView.style.setProperty('--xterm-composition-cell-width', this._renderService.dimensions.css.cell.width + 'px');
      this._compositionView.style.left = cursorLeft + 'px';
      this._compositionView.style.top = cursorTop + 'px';
      this._compositionView.style.height = cellHeight + 'px';
      this._compositionView.style.lineHeight = cellHeight + 'px';
      this._compositionView.style.fontFamily = this._optionsService.rawOptions.fontFamily;
      this._compositionView.style.fontSize = this._optionsService.rawOptions.fontSize + 'px';
      if (this._compositionPreedit && this._unicodeService && typeof Intl.Segmenter !== 'undefined') {
        this._preeditRenderer ??= new CompositionPreeditRenderer(
          this._unicodeService, this._compositionView.ownerDocument, () => this.updateCompositionElements(true)
        );
        this._renderPreedit(this._compositionPreedit);
      }
      // After the preedit render, which can move the caret into or out of the preedit.
      this._styleCompositionCaret();
      const cellWidth = this._renderService.dimensions.css.cell.width;
      // Limit the composition view width to the space between the cursor and
      // the terminal's right edge, preventing it from overflowing the terminal.
      const terminalMaxWidth = this._bufferService.cols * cellWidth - cursorLeft;
      this._compositionView.style.overflow = 'hidden';
      if (!this._compositionPreedit) {
        this._compositionView.style.maxWidth = terminalMaxWidth + 'px';
      }
      const anchorBounds =
        (this._compositionPreedit ?? this._compositionView).getBoundingClientRect();
      const boundaryWidth = this._compositionBoundaryCol !== undefined
        ? Math.max(0, (this._compositionBoundaryCol - cursorX) * cellWidth)
        : terminalMaxWidth;
      const fitsBoundary = anchorBounds.width < boundaryWidth;
      const maxWidth = this._compositionBoundaryCol !== undefined && fitsBoundary
        ? Math.min(terminalMaxWidth, boundaryWidth)
        : terminalMaxWidth;
      this._compositionView.style.maxWidth = maxWidth + 'px';
      const anchorLeft = cursorLeft + Math.min(0, maxWidth - anchorBounds.width);
      // End alignment clips the start of an over-wide preedit. Like a text field scrolling to its
      // insertion point, slide the preedit right until a caret placed inside it is in view.
      const clipped = Math.max(0, anchorBounds.width - maxWidth);
      const caret = this._compositionCaret;
      const shift = clipped > 0 && caret && this._isCaretInPreedit()
        ? Math.max(0, clipped - (caret.getBoundingClientRect().left - anchorBounds.left))
        : 0;
      if (this._compositionPreedit) {
        this._compositionPreedit.style.transform = shift ? `translateX(${shift}px)` : '';
      }
      const showsRemainder =
        Boolean(this._compositionRemainder) && anchorBounds.width < maxWidth && fitsBoundary;
      if (this._compositionRemainder) {
        this._compositionRemainder.style.display = showsRemainder ? '' : 'none';
      }
      // End alignment keeps the caret visible when the preedit consumes the remaining width.
      this._compositionView.style.direction = 'ltr';
      this._compositionView.style.display = showsRemainder ? '' : 'flex';
      this._compositionView.style.justifyContent = showsRemainder ? '' : 'flex-end';
      // Without a preedit the view shows another writer's text (Orca's iPad Hangul overlay), which
      // sets its own colours.
      if (this._compositionPreedit) {
        this._compositionView.style.background = this._viewBackground?.css ?? '#000';
        this._compositionView.style.color = this._viewForeground?.css ?? '#FFF';
      }
      // Sized and placed to match the preedit, not the whole view, so the candidate window
      // anchors to the composing text rather than the end of the rendered tail. The clamp has to
      // be applied here and not only in Orca's terminal-ime-candidate-anchor.ts, because
      // CoreBrowserTerminal calls this from onRender as well as from composition events, and a
      // render can land after the last composition event that module can hear.
      this._textarea.style.left = anchorLeft + 'px';
      this._textarea.style.top = cursorTop + 'px';
      // Ensure the text area is at least 1x1, otherwise certain IMEs may break
      this._textarea.style.width = Math.max(anchorBounds.width, 1) + 'px';
      this._textarea.style.height = Math.max(anchorBounds.height, 1) + 'px';
      this._textarea.style.lineHeight = anchorBounds.height + 'px';
    } else {
      this._styleCompositionCaret();
    }

    if (!dontRecurse) {
      this._cancelDeferredTimer(this._compositionViewTimer);
      this._compositionViewTimer = this._defer(() => this.updateCompositionElements(true));
    }
  }
}

const CJK = /^[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\uac00-\ud7a3\u3131-\u318e\uff01-\uff60]$/u;
const NATIVE = /[\p{Mark}\p{Extended_Pictographic}]/u;
const MAX_PREEDIT_LAYOUT_WORK = 128;

class CompositionPreeditRenderer extends Disposable {
  private readonly _segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  private _measure?: WidthCacheFontVariantCanvas;
  private _preedit?: HTMLElement;
  private _font = '';
  private _selectionStart?: number;
  private _selectionEnd?: number;

  constructor(private readonly _unicodeService: IUnicodeService, doc: Document, refresh: () => void) {
    super();
    if (doc.fonts) {
      this._register(addDisposableListener(doc.fonts, 'loadingdone', () => {
        this._font = '';
        if (this._preedit) {
          refresh();
        }
      }));
    }
  }

  public clear(): void {
    this._preedit = undefined;
    this._font = '';
  }

  public override dispose(): void {
    this.clear();
    this._measure = undefined;
    super.dispose();
  }

  public render(preedit: HTMLElement, selection?: IPosition): void {
    const doc = preedit.ownerDocument;
    const style = doc.defaultView?.getComputedStyle(preedit);
    if (!style) {
      return;
    }
    const font = [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle, doc.defaultView?.devicePixelRatio].join('|');
    if (
      this._preedit === preedit &&
      this._font === font &&
      this._selectionStart === selection?.start &&
      this._selectionEnd === selection?.end
    ) {
      return;
    }
    this._preedit = preedit;
    this._font = font;
    this._selectionStart = selection?.start;
    this._selectionEnd = selection?.end;
    const data = (preedit.textContent ?? '').slice(1, -1);
    const widths = new Map<string, number>();
    const nodes: Node[] = [doc.createTextNode('‎')];
    let start = 0;
    let spacing: string | undefined;
    let selected = false;
    let work = 0;
    const emit = (end: number, countLayoutWork: boolean = true): void => {
      if (end === start) {
        return;
      }
      const text = data.slice(start, end);
      if (spacing === undefined && !selected) {
        nodes.push(doc.createTextNode(text));
      } else {
        const span = doc.createElement('span');
        if (spacing !== undefined) {
          span.style.letterSpacing = spacing;
          span.style.fontKerning = 'none';
          if (countLayoutWork) {
            work++;
          }
        }
        span.style.textDecoration = 'inherit';
        if (selected) {
          span.classList.add('xterm-composition-preedit-selected');
          span.style.backgroundColor = 'var(--xterm-composition-selection-background)';
          span.style.color = 'var(--xterm-composition-selection-foreground)';
        }
        span.textContent = text;
        nodes.push(span);
      }
      start = end;
    };
    for (const { segment, index } of this._segmenter.segment(data)) {
      // Why: a clause boundary inside a grapheme highlights the whole grapheme.
      const nextSelected =
        selection !== undefined && index < selection.end && index + segment.length > selection.start;
      let nextSpacing: string | undefined;
      const columns = this._unicodeService.wcwidth(segment.codePointAt(0)!);
      // Bound cold measurements and styled runs without changing an already-corrected prefix.
      if (work < MAX_PREEDIT_LAYOUT_WORK && CJK.test(segment) && !NATIVE.test(segment) && (columns === 2 || /^[\uff61-\uff9f]$/u.test(segment))) {
        let width = widths.get(segment);
        if (width === undefined) {
          this._measure ??= new WidthCacheFontVariantCanvas();
          this._measure.setFont(style.fontFamily, parseFloat(style.fontSize), parseFloat(style.fontWeight) || 400, style.fontStyle === 'italic');
          width = this._measure.measure(segment);
          widths.set(segment, width);
          work++;
        }
        nextSpacing = `calc(var(--xterm-composition-cell-width) * ${columns} - ${width}px)`;
      }
      const spacingChanged = nextSpacing !== spacing;
      if (spacingChanged || nextSelected !== selected) {
        // Why: selection-only splits do not add layout or measurement work.
        emit(index, spacingChanged);
        spacing = nextSpacing;
        selected = nextSelected;
      }
    }
    emit(data.length);
    nodes.push(doc.createTextNode('‎'));
    preedit.replaceChildren(...nodes);
  }

  /**
   * Inserts the caret into the rendered preedit at the first grapheme boundary at or after
   * `offset`, splitting the one text node there. Places nothing and returns false when that
   * boundary is the end of the preedit.
   */
  public placeCaret(preedit: HTMLElement, caret: HTMLElement, offset: number): boolean {
    // Skip the leading LRM. Each child is a text node or a run span holding one.
    let remaining = offset + 1;
    for (let child = preedit.firstChild; child; child = child.nextSibling) {
      const text = isTextNode(child) ? child : child.firstChild;
      if (!text || !isTextNode(text)) {
        continue;
      }
      // The preedit ends before the trailing LRM, the last code unit of the last child.
      const end = child === preedit.lastChild ? text.length - 1 : text.length;
      if (remaining < end) {
        // Runs start on grapheme boundaries, so the boundary can be searched within this node.
        const segment = this._segmenter.segment(text.data).containing(remaining);
        const boundary = !segment || segment.index === remaining ? remaining : segment.index + segment.segment.length;
        if (boundary === 0) {
          child.before(caret);
          return true;
        }
        if (boundary < end) {
          text.splitText(boundary);
          text.after(caret);
          return true;
        }
      }
      remaining = Math.max(0, remaining - text.length);
    }
    return false;
  }

  /** Takes the caret out of the preedit, rejoining the text node that placing it split. */
  public removeCaret(preedit: HTMLElement, caret: HTMLElement): void {
    if (!preedit.contains(caret)) {
      return;
    }
    const before = caret.previousSibling;
    const after = caret.nextSibling;
    caret.remove();
    if (before && after && isTextNode(before) && isTextNode(after)) {
      before.appendData(after.data);
      after.remove();
    }
  }
}

function isTextNode(node: Node): node is Text {
  return node.nodeType === Node.TEXT_NODE;
}

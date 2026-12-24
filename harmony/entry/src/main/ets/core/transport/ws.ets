import { webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';

export interface WsHandlers {
  onOpen: () => void;
  onMessage: (data: string | ArrayBuffer) => void;
  onClose: (code: number, reason: string) => void;
  onError: (message: string) => void;
}

const CONNECT_TIMEOUT_MS = 12000;

export class WsConnection {
  private socket: webSocket.WebSocket | null = null;
  private opened: boolean = false;
  private closed: boolean = false;
  private handlers: WsHandlers;
  private connectTimer: number = -1;
  private sendChain: Promise<void> = Promise.resolve();

  constructor(handlers: WsHandlers) {
    this.handlers = handlers;
  }

  connect(url: string): void {
    const socket = webSocket.createWebSocket();
    this.socket = socket;
    this.opened = false;
    this.closed = false;

    socket.on('open', (error: BusinessError, value: Object) => {
      if (this.socket !== socket) {
        return;
      }
      if (error !== undefined && error !== null && error.code !== undefined && error.code !== 0) {
        this.fail(`open error: ${error.code} ${error.message ?? ''}`);
        return;
      }
      this.opened = true;
      this.clearConnectTimer();
      this.handlers.onOpen();
    });

    socket.on('message', (error: BusinessError, value: string | ArrayBuffer) => {
      if (this.socket !== socket) {
        return;
      }
      if (error !== undefined && error !== null && error.code !== undefined && error.code !== 0) {
        this.handlers.onError(`message error: ${error.code} ${error.message ?? ''}`);
        return;
      }
      this.handlers.onMessage(value);
    });

    socket.on('close', (error: BusinessError, value: webSocket.CloseResult) => {
      if (this.socket !== socket) {
        return;
      }
      this.handleClose(value !== undefined && value !== null ? (value.code ?? 0) : 0,
        value !== undefined && value !== null ? (value.reason ?? '') : '');
    });

    socket.on('error', (error: BusinessError) => {
      if (this.socket !== socket) {
        return;
      }
      const code = error !== undefined && error !== null ? (error.code ?? 0) : 0;
      const message = error !== undefined && error !== null ? (error.message ?? '') : '';
      this.handlers.onError(`socket error: ${code} ${message}`);
    });

    this.connectTimer = setTimeout(() => {
      this.connectTimer = -1;
      if (this.socket === socket && !this.opened) {
        this.fail('connect timeout');
      }
    }, CONNECT_TIMEOUT_MS);

    socket.connect(url).catch((error: BusinessError) => {
      if (this.socket !== socket) {
        return;
      }
      this.fail(`connect failed: ${error.code} ${error.message ?? ''}`);
    });
  }

  private fail(message: string): void {
    if (this.closed) {
      return;
    }
    this.handlers.onError(message);
    this.handleClose(1006, message);
  }

  private handleClose(code: number, reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.opened = false;
    this.clearConnectTimer();
    this.cleanupSocket();
    this.handlers.onClose(code, reason);
  }

  private cleanupSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket === null) {
      return;
    }
    try {
      socket.off('open');
      socket.off('message');
      socket.off('close');
      socket.off('error');
    } catch {
      // Best-effort listener cleanup.
    }
    try {
      socket.close().catch(() => {
      });
    } catch {
      // Already closed.
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== -1) {
      clearTimeout(this.connectTimer);
      this.connectTimer = -1;
    }
  }

  isOpen(): boolean {
    return this.opened && !this.closed;
  }

  sendText(text: string): boolean {
    const socket = this.socket;
    if (!this.isOpen() || socket === null) {
      return false;
    }
    this.sendChain = this.sendChain.then(() => {
      return socket.send(text).then(() => {
      }, (error: BusinessError) => {
        this.handlers.onError(`send text failed: ${error.code} ${error.message ?? ''}`);
      });
    });
    return true;
  }

  sendBinary(bytes: Uint8Array): boolean {
    const socket = this.socket;
    if (!this.isOpen() || socket === null) {
      return false;
    }
    const buffer = new ArrayBuffer(bytes.length);
    const copy = new Uint8Array(buffer);
    copy.set(bytes);
    this.sendChain = this.sendChain.then(() => {
      return socket.send(buffer).then(() => {
      }, (error: BusinessError) => {
        this.handlers.onError(`send binary failed: ${error.code} ${error.message ?? ''}`);
      });
    });
    return true;
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.opened = false;
    this.clearConnectTimer();
    this.cleanupSocket();
  }
}

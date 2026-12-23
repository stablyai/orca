export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'handshaking'
  | 'connected'
  | 'reconnecting'
  | 'auth-failed';

export type JsonObject = Record<string, Object>;

export interface RpcError {
  code: string;
  message: string;
  data?: Object;
}

export interface RpcResponse {
  id: string;
  ok: boolean;
  result?: Object;
  error?: RpcError;
  streaming?: boolean;
  _meta?: Object;
}

export interface SendRequestOptions {
  timeoutMs?: number;
  failWhenDisconnected?: boolean;
  envelope?: JsonObject;
  beforeSend?: () => void;
}

export type StreamListener = (payload: JsonObject) => void;

export type StateListener = (state: ConnectionState) => void;

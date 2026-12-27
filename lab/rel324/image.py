import base64, struct, zlib, sys
def png(w, h):
    raw = b''.join(b'\0' + b''.join(bytes((x*4 % 256, y*4 % 256, 120)) for x in range(w)) for y in range(h))
    ch = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw)) + ch(b'IEND', b'')
d = png(120, 80); b = base64.b64encode(d).decode()
print('iterm:'); sys.stdout.write(f'\x1b]1337;File=inline=1;size={len(d)}:{b}\x07\r\n')
print('kitty:'); sys.stdout.write(f'\x1b_Ga=T,f=100;{b}\x1b\\\r\n')
print('sixel:'); sys.stdout.write('\x1bPq"1;1;60;12#1;2;100;0;0#1!60~-!60~\x1b\\\r\n')
print('images-end')

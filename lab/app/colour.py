import sys
a, b = int(sys.argv[1]), int(sys.argv[2])
w = sys.stdout.write
for i in range(a, b + 1):
    c = i % 7 + 1
    w(f'\x1b[3{c}mrow {i}\x1b[0m \x1b[1;4{c}m bold \x1b[0m \x1b[38;2;{i % 256};90;200mrgb {"=" * (i % 40)}\x1b[0m\n')
